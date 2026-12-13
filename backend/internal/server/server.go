package server

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"present/internal/database"
	"present/internal/faces"
)

const (
	cookieName     = "present_session"
	accessLifetime = 12 * time.Hour
)

type Embedder interface {
	Embed(ctx context.Context, image []byte, wait bool) ([]float32, error)
}

type Config struct {
	AdminUsername string
	AdminPassword string
	Origin        string
	SecureCookie  bool
	Threshold     float64
	Margin        float64
}

type Server struct {
	db           *database.Store
	engine       Embedder
	config       Config
	usernameHash [32]byte
	passwordHash [32]byte
	lastLogin    atomic.Int64
}

func New(db *database.Store, engine Embedder, config Config) http.Handler {
	usernameHash := sha256.Sum256([]byte(config.AdminUsername))
	passwordHash := sha256.Sum256([]byte(config.AdminPassword))
	config.AdminUsername, config.AdminPassword = "", ""
	srv := &Server{db: db, engine: engine, config: config, usernameHash: usernameHash, passwordHash: passwordHash}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", srv.health)
	mux.HandleFunc("GET /api/access", srv.access)
	mux.HandleFunc("POST /api/access/login", srv.login)
	mux.HandleFunc("POST /api/access/logout", srv.logout)
	mux.HandleFunc("POST /api/access/kiosk", srv.staff(srv.launchKiosk))

	mux.HandleFunc("GET /api/people", srv.staff(srv.people))
	mux.HandleFunc("POST /api/people", srv.staff(srv.enroll))
	mux.HandleFunc("POST /api/people/manual", srv.staff(srv.addPerson))
	mux.HandleFunc("DELETE /api/people/{id}/biometrics", srv.staff(srv.unenroll))
	mux.HandleFunc("GET /api/sessions", srv.staff(srv.sessions))
	mux.HandleFunc("POST /api/sessions", srv.staff(srv.startSession))
	mux.HandleFunc("GET /api/sessions/{id}", srv.staff(srv.report))
	mux.HandleFunc("POST /api/sessions/{id}/close", srv.staff(srv.closeSession))
	mux.HandleFunc("POST /api/sessions/{id}/corrections", srv.staff(srv.correct))
	mux.HandleFunc("GET /api/sessions/{id}/csv", srv.staff(srv.exportCSV))

	mux.HandleFunc("GET /api/kiosk/session", srv.kiosk(srv.kioskSession))
	mux.HandleFunc("POST /api/kiosk/scan", srv.kiosk(srv.scan))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			origin := r.Header.Get("Origin")
			if (origin != "" && origin != config.Origin) || r.Header.Get("Sec-Fetch-Site") == "cross-site" {
				fail(w, http.StatusForbidden, "This request must come from the attendance app.")
				return
			}
		}
		mux.ServeHTTP(w, r)
	})
}

func respond(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		slog.Debug("encode response", "error", err)
	}
}

func fail(w http.ResponseWriter, status int, message string) {
	respond(w, status, map[string]string{"error": message})
}

func internal(w http.ResponseWriter, err error) {
	slog.Error("request failed", "error", err)
	fail(w, http.StatusInternalServerError, "Something went wrong. Try again.")
}

func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	if err := s.db.Ping(r.Context()); err != nil {
		fail(w, http.StatusServiceUnavailable, "Database unavailable.")
		return
	}
	respond(w, 200, map[string]string{"status": "ok"})
}

func bodyJSON(w http.ResponseWriter, r *http.Request, maxBytes int64, dest any) bool {
	media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if media != "application/json" {
		fail(w, http.StatusUnsupportedMediaType, "Send JSON for this request.")
		return false
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBytes))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dest); err != nil || decoder.Decode(new(any)) != io.EOF {
		fail(w, http.StatusBadRequest, "Invalid request data.")
		return false
	}
	return true
}

func token(r *http.Request) []byte {
	cookie, err := r.Cookie(cookieName)
	if err != nil {
		return nil
	}
	decoded, err := base64.RawURLEncoding.DecodeString(cookie.Value)
	if err != nil || len(decoded) != 32 {
		return nil
	}
	hash := sha256.Sum256(decoded)
	return hash[:]
}

func (s *Server) issue(w http.ResponseWriter, r *http.Request, role string) error {
	value := ""
	expires := time.Now().Add(accessLifetime)
	maxAge := int(accessLifetime / time.Second)
	var next []byte
	if role != "" {
		random := make([]byte, 32)
		if _, err := rand.Read(random); err != nil {
			return err
		}
		value = base64.RawURLEncoding.EncodeToString(random)
		hash := sha256.Sum256(random)
		next = hash[:]
	} else {
		maxAge = -1
		expires = time.Unix(0, 0)
	}
	if err := s.db.ChangeAccess(r.Context(), token(r), next, role, expires); err != nil {
		return err
	}
	http.SetCookie(w, &http.Cookie{
		Name: cookieName, Value: value, Path: "/", Expires: expires, MaxAge: maxAge,
		HttpOnly: true, Secure: s.config.SecureCookie, SameSite: http.SameSiteStrictMode,
	})
	return nil
}

func (s *Server) access(w http.ResponseWriter, r *http.Request) {
	role, err := s.db.Role(r.Context(), token(r))
	if err != nil {
		internal(w, err)
		return
	}
	respond(w, 200, map[string]string{"role": role})
}

func (s *Server) login(w http.ResponseWriter, r *http.Request) {
	now := time.Now().UnixNano()
	last := s.lastLogin.Load()
	if now-last < int64(350*time.Millisecond) || !s.lastLogin.CompareAndSwap(last, now) {
		w.Header().Set("Retry-After", "1")
		fail(w, http.StatusTooManyRequests, "Wait a moment and try again.")
		return
	}
	var input struct{ Username, Password string }
	if !bodyJSON(w, r, 4096, &input) {
		return
	}
	username := sha256.Sum256([]byte(strings.TrimSpace(input.Username)))
	password := sha256.Sum256([]byte(input.Password))
	matches := subtle.ConstantTimeCompare(username[:], s.usernameHash[:]) &
		subtle.ConstantTimeCompare(password[:], s.passwordHash[:])
	if matches != 1 {
		fail(w, http.StatusUnauthorized, "Incorrect admin ID or password.")
		return
	}
	if err := s.issue(w, r, "staff"); err != nil {
		internal(w, err)
		return
	}
	respond(w, 200, map[string]string{"role": "staff"})
}

func (s *Server) logout(w http.ResponseWriter, r *http.Request) {
	if err := s.issue(w, r, ""); err != nil {
		internal(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) launchKiosk(w http.ResponseWriter, r *http.Request) {
	active, err := s.db.OpenSession(r.Context())
	if err != nil {
		internal(w, err)
		return
	}
	if active == nil {
		fail(w, http.StatusConflict, "Start a session before opening the kiosk.")
		return
	}
	if err := s.issue(w, r, "kiosk"); err != nil {
		internal(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) protect(allowed string, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		role, err := s.db.Role(r.Context(), token(r))
		if err != nil {
			internal(w, err)
			return
		}
		if role == "" {
			fail(w, http.StatusUnauthorized, "Sign in to continue.")
			return
		}
		if role != allowed {
			fail(w, http.StatusForbidden, "This action requires "+allowed+" access.")
			return
		}
		next(w, r)
	}
}
func (s *Server) staff(next http.HandlerFunc) http.HandlerFunc { return s.protect("staff", next) }
func (s *Server) kiosk(next http.HandlerFunc) http.HandlerFunc { return s.protect("kiosk", next) }

func validText(value string, max int) bool {
	return value != "" && utf8.RuneCountInString(value) <= max
}

func pathID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id < 1 {
		fail(w, http.StatusBadRequest, "Invalid ID.")
		return 0, false
	}
	return id, true
}

func (s *Server) people(w http.ResponseWriter, r *http.Request) {
	people, err := s.db.People(r.Context())
	if err != nil {
		internal(w, err)
		return
	}
	respond(w, 200, people)
}

func (s *Server) addPerson(w http.ResponseWriter, r *http.Request) {
	var input struct{ Name, Reference string }
	if !bodyJSON(w, r, 4096, &input) {
		return
	}
	name, reference := strings.TrimSpace(input.Name), strings.ToUpper(strings.TrimSpace(input.Reference))
	if !validText(name, 100) || !validText(reference, 60) {
		fail(w, http.StatusBadRequest, "Enter a name and an ID.")
		return
	}
	person, err := s.db.AddPerson(r.Context(), name, reference)
	if errors.Is(err, database.ErrDuplicate) {
		fail(w, http.StatusConflict, "That ID already belongs to a person.")
	} else if err != nil {
		internal(w, err)
	} else {
		respond(w, http.StatusCreated, person)
	}
}

func (s *Server) enroll(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 3*faces.FrameLimit+(64<<10))
	if err := r.ParseMultipartForm(3*faces.FrameLimit + (64 << 10)); err != nil {
		fail(w, http.StatusBadRequest, "Send three JPEG or PNG samples under 2 MB each.")
		return
	}
	defer r.MultipartForm.RemoveAll()
	name := strings.TrimSpace(r.PostFormValue("name"))
	reference := strings.ToUpper(strings.TrimSpace(r.PostFormValue("reference")))
	files := r.MultipartForm.File["samples"]
	if !validText(name, 100) || !validText(reference, 60) || len(files) != 3 {
		fail(w, http.StatusBadRequest, "Enter a name, an ID, and three clear face samples.")
		return
	}
	if r.PostFormValue("consent") != "yes" {
		fail(w, http.StatusBadRequest, "Confirm the person agreed to facial enrollment.")
		return
	}

	embeddings := make([][]float32, 0, 3)
	for i, sample := range files {
		if sample.Size < 1 || sample.Size > faces.FrameLimit {
			fail(w, http.StatusBadRequest, fmt.Sprintf("Sample %d must be a non-empty image under 2 MB.", i+1))
			return
		}
		file, err := sample.Open()
		if err != nil {
			internal(w, err)
			return
		}
		data, err := io.ReadAll(io.LimitReader(file, faces.FrameLimit+1))
		file.Close()
		if err != nil {
			internal(w, err)
			return
		}
		embedded, err := s.engine.Embed(r.Context(), data, true)
		if err != nil {
			if faceStatus(err) == "" {
				internal(w, err)
			} else {
				fail(w, http.StatusUnprocessableEntity, fmt.Sprintf("Sample %d: %s.", i+1, err))
			}
			return
		}
		for _, previous := range embeddings {
			if faces.Cosine(previous, embedded) < s.config.Threshold {
				fail(w, http.StatusUnprocessableEntity, "The samples need to show the same person. Capture them again.")
				return
			}
		}
		embeddings = append(embeddings, embedded)
	}
	person, err := s.db.Enroll(r.Context(), name, reference, faces.Model, embeddings)
	if errors.Is(err, database.ErrDuplicate) {
		fail(w, http.StatusConflict, "That ID is already enrolled.")
	} else if err != nil {
		internal(w, err)
	} else {
		respond(w, http.StatusCreated, person)
	}
}

func (s *Server) unenroll(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	err := s.db.Unenroll(r.Context(), id)
	if errors.Is(err, database.ErrNotFound) {
		fail(w, http.StatusNotFound, "This person has no active enrollment.")
	} else if err != nil {
		internal(w, err)
	} else {
		w.WriteHeader(http.StatusNoContent)
	}
}

func (s *Server) sessions(w http.ResponseWriter, r *http.Request) {
	sessions, err := s.db.Sessions(r.Context())
	if err != nil {
		internal(w, err)
		return
	}
	respond(w, 200, sessions)
}

func (s *Server) startSession(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Name      string
		PersonIDs []int64
	}
	if !bodyJSON(w, r, 1<<20, &input) {
		return
	}
	input.Name = strings.TrimSpace(input.Name)
	if !validText(input.Name, 100) || len(input.PersonIDs) == 0 {
		fail(w, http.StatusBadRequest, "Enter a session name and select at least one person.")
		return
	}
	slices.Sort(input.PersonIDs)
	session, err := s.db.CreateSession(r.Context(), input.Name, slices.Compact(input.PersonIDs))
	switch {
	case errors.Is(err, database.ErrSessionOpen):
		fail(w, http.StatusConflict, "Close the current session before starting another.")
	case errors.Is(err, database.ErrRoster):
		fail(w, http.StatusBadRequest, "The roster can only include active people.")
	case err != nil:
		internal(w, err)
	default:
		respond(w, http.StatusCreated, session)
	}
}

func (s *Server) report(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	report, err := s.db.Report(r.Context(), id)
	if errors.Is(err, database.ErrNotFound) {
		fail(w, http.StatusNotFound, "Session could not be found.")
	} else if err != nil {
		internal(w, err)
	} else {
		respond(w, 200, report)
	}
}

func (s *Server) closeSession(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	err := s.db.CloseSession(r.Context(), id)
	if errors.Is(err, database.ErrNotFound) {
		fail(w, http.StatusNotFound, "This session is no longer open.")
	} else if err != nil {
		internal(w, err)
	} else {
		w.WriteHeader(http.StatusNoContent)
	}
}

func (s *Server) correct(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var input struct {
		PersonID int64
		Present  *bool
		Reason   string
	}
	if !bodyJSON(w, r, 8192, &input) {
		return
	}
	input.Reason = strings.TrimSpace(input.Reason)
	if input.PersonID < 1 || input.Present == nil || !validText(input.Reason, 300) {
		fail(w, http.StatusBadRequest, "A person, attendance status, and reason are required.")
		return
	}
	err := s.db.Correct(r.Context(), id, input.PersonID, *input.Present, input.Reason)
	switch {
	case errors.Is(err, database.ErrNotFound):
		fail(w, http.StatusNotFound, "This person is outside the session roster.")
	case errors.Is(err, database.ErrUnchanged):
		fail(w, http.StatusConflict, "Attendance already has this status.")
	case err != nil:
		internal(w, err)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

func spreadsheetText(value string) string {
	if strings.HasPrefix(value, "\t") || strings.HasPrefix(value, "\r") || strings.HasPrefix(value, "\n") ||
		strings.HasPrefix(strings.TrimSpace(value), "=") || strings.HasPrefix(strings.TrimSpace(value), "+") ||
		strings.HasPrefix(strings.TrimSpace(value), "-") || strings.HasPrefix(strings.TrimSpace(value), "@") {
		return "'" + value
	}
	return value
}

func (s *Server) exportCSV(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	report, err := s.db.Report(r.Context(), id)
	if errors.Is(err, database.ErrNotFound) {
		fail(w, http.StatusNotFound, "Session could not be found.")
		return
	}
	if err != nil {
		internal(w, err)
		return
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=attendance-%d.csv", id))
	csvWriter := csv.NewWriter(w)
	csvWriter.Write([]string{"session", "id", "name", "status", "method", "check_in_utc"})
	for _, row := range report.Rows {
		status, method, at := "pending", "", ""
		if row.MarkedAt != nil && row.Method != nil {
			status, method, at = "present", *row.Method, row.MarkedAt.UTC().Format(time.RFC3339)
		} else if report.Session.ClosedAt != nil {
			status = "absent"
		}
		csvWriter.Write([]string{spreadsheetText(report.Session.Name), spreadsheetText(row.Reference), spreadsheetText(row.Name), status, method, at})
	}
	csvWriter.Flush()
	if err := csvWriter.Error(); err != nil {
		slog.Debug("stream attendance report", "error", err)
	}
}

func (s *Server) kioskSession(w http.ResponseWriter, r *http.Request) {
	active, err := s.db.OpenSession(r.Context())
	if err != nil {
		internal(w, err)
		return
	}
	respond(w, 200, active)
}

func (s *Server) scan(w http.ResponseWriter, r *http.Request) {
	media, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if media != "image/jpeg" && media != "image/png" {
		fail(w, http.StatusUnsupportedMediaType, "Send a JPEG or PNG camera frame.")
		return
	}
	id, err := strconv.ParseInt(r.URL.Query().Get("sessionId"), 10, 64)
	if err != nil || id < 1 {
		fail(w, http.StatusBadRequest, "An active session ID is required.")
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, faces.FrameLimit))
	if err != nil {
		fail(w, http.StatusBadRequest, "Camera frame could not be read.")
		return
	}
	embed, err := s.engine.Embed(r.Context(), data, false)
	if err != nil {
		if status := faceStatus(err); status != "" {
			respond(w, 200, database.Scan{Status: status})
		} else {
			internal(w, err)
		}
		return
	}
	scan, err := s.db.CheckIn(r.Context(), id, faces.Model, embed, s.config.Threshold, s.config.Margin)
	if err != nil {
		internal(w, err)
		return
	}
	respond(w, 200, scan)
}

func faceStatus(err error) string {
	switch {
	case errors.Is(err, faces.ErrNoFace):
		return "no_face"
	case errors.Is(err, faces.ErrMultiple):
		return "multiple_faces"
	case errors.Is(err, faces.ErrQuality), errors.Is(err, faces.ErrImage):
		return "poor_quality"
	case errors.Is(err, faces.ErrBusy):
		return "busy"
	default:
		return ""
	}
}

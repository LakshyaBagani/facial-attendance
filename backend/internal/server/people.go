package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/mail"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"present/internal/database"
	"present/internal/faces"
	"present/internal/payroll"
)

const (
	faceUploadLimit = 3*faces.FrameLimit + (64 << 10)
	maxRate         = 10_000_000_000 // minor units
)

var phonePattern = regexp.MustCompile(`^\+?[0-9][0-9 ()-]{5,22}[0-9]$`)

func (s *Server) settings(w http.ResponseWriter, r *http.Request) {
	respond(w, 200, map[string]string{"timezone": s.config.Zone.String(), "currency": s.config.Currency})
}

func (s *Server) people(w http.ResponseWriter, r *http.Request) {
	people, err := s.db.People(r.Context())
	if err != nil {
		internal(w, err)
		return
	}
	respond(w, 200, people)
}

// clean trims the details and returns a message for the first field that is not usable.
func clean(d *database.Details) string {
	for _, field := range []*string{&d.Reference, &d.Name, &d.Phone, &d.Email, &d.JobTitle, &d.JoinedOn, &d.Address, &d.EmergencyContact} {
		*field = strings.TrimSpace(*field)
	}
	d.Reference = strings.ToUpper(d.Reference)
	if !validText(d.Name, 100) || !validText(d.Reference, 60) {
		return "Enter a name and an employee ID."
	}
	if d.Phone != "" && !phonePattern.MatchString(d.Phone) {
		return "Enter a valid phone number, such as +91 98765 43210."
	}
	if d.Email != "" {
		if address, err := mail.ParseAddress(d.Email); err != nil || address.Address != d.Email || len(d.Email) > 200 {
			return "Enter a valid email address."
		}
	}
	if d.JoinedOn != "" {
		if _, err := time.Parse("2006-01-02", d.JoinedOn); err != nil {
			return "Enter a valid joining date."
		}
	}
	if utf8.RuneCountInString(d.JobTitle) > 100 || utf8.RuneCountInString(d.Address) > 300 || utf8.RuneCountInString(d.EmergencyContact) > 150 {
		return "One of the details is too long."
	}
	if d.MinutesPerDay < 60 || d.MinutesPerDay > 24*60 {
		return "Hours in a full day must be between 1 and 24."
	}
	switch d.PayType {
	case "":
		d.PayRate, d.OvertimeRate = 0, 0
	case payroll.Hourly, payroll.Daily, payroll.Monthly:
		if d.PayRate < 1 || d.PayRate > maxRate || d.OvertimeRate < 0 || d.OvertimeRate > maxRate {
			return "Enter a pay amount above zero."
		}
		if d.PayType == payroll.Hourly {
			d.OvertimeRate = 0
		}
	default:
		return "Choose hourly, daily, or monthly pay."
	}
	return ""
}

// embedSamples reads the three face photos from a parsed form. It answers the request itself when they are not usable.
func (s *Server) embedSamples(w http.ResponseWriter, r *http.Request) ([][]float32, bool) {
	files := r.MultipartForm.File["samples"]
	if len(files) != 3 {
		fail(w, http.StatusBadRequest, "Add three clear face photos.")
		return nil, false
	}
	if r.PostFormValue("consent") != "yes" {
		fail(w, http.StatusBadRequest, "Confirm the person agreed to facial enrollment.")
		return nil, false
	}
	embeddings := make([][]float32, 0, 3)
	for i, sample := range files {
		if sample.Size < 1 || sample.Size > faces.FrameLimit {
			fail(w, http.StatusBadRequest, fmt.Sprintf("Sample %d must be a non-empty image under 2 MB.", i+1))
			return nil, false
		}
		file, err := sample.Open()
		if err != nil {
			internal(w, err)
			return nil, false
		}
		data, err := io.ReadAll(io.LimitReader(file, faces.FrameLimit+1))
		file.Close()
		if err != nil {
			internal(w, err)
			return nil, false
		}
		embedded, err := s.engine.Embed(r.Context(), data, true)
		if err != nil {
			if faceStatus(err) == "" {
				internal(w, err)
			} else {
				fail(w, http.StatusUnprocessableEntity, fmt.Sprintf("Sample %d: %s.", i+1, err))
			}
			return nil, false
		}
		for _, previous := range embeddings {
			if faces.Cosine(previous, embedded) < s.config.Threshold {
				fail(w, http.StatusUnprocessableEntity, "The samples need to show the same person. Capture them again.")
				return nil, false
			}
		}
		embeddings = append(embeddings, embedded)
	}
	return embeddings, true
}

func parseUpload(w http.ResponseWriter, r *http.Request) bool {
	r.Body = http.MaxBytesReader(w, r.Body, faceUploadLimit)
	if err := r.ParseMultipartForm(faceUploadLimit); err != nil {
		fail(w, http.StatusBadRequest, "Send three JPEG or PNG samples under 2 MB each.")
		return false
	}
	return true
}

func personResult(w http.ResponseWriter, status int, person database.Person, err error) {
	switch {
	case errors.Is(err, database.ErrDuplicate):
		fail(w, http.StatusConflict, "That ID already belongs to another employee.")
	case errors.Is(err, database.ErrDeleted):
		fail(w, http.StatusConflict, "That ID belongs to a deleted employee. Restore them from the Employees page, or use another ID.")
	case errors.Is(err, database.ErrNotFound):
		fail(w, http.StatusNotFound, "This employee could not be found.")
	case err != nil:
		internal(w, err)
	default:
		respond(w, status, person)
	}
}

// createPerson takes a form with the details as JSON and, optionally, three face photos.
func (s *Server) createPerson(w http.ResponseWriter, r *http.Request) {
	if !parseUpload(w, r) {
		return
	}
	defer r.MultipartForm.RemoveAll()
	var details database.Details
	decoder := json.NewDecoder(strings.NewReader(r.PostFormValue("details")))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&details); err != nil {
		fail(w, http.StatusBadRequest, "Invalid request data.")
		return
	}
	if message := clean(&details); message != "" {
		fail(w, http.StatusBadRequest, message)
		return
	}
	var embeddings [][]float32
	if len(r.MultipartForm.File["samples"]) > 0 {
		var ok bool
		if embeddings, ok = s.embedSamples(w, r); !ok {
			return
		}
	}
	person, err := s.db.CreatePerson(r.Context(), details, faces.Model, embeddings)
	personResult(w, http.StatusCreated, person, err)
}

func (s *Server) updatePerson(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var details database.Details
	if !bodyJSON(w, r, 8192, &details) {
		return
	}
	if message := clean(&details); message != "" {
		fail(w, http.StatusBadRequest, message)
		return
	}
	person, err := s.db.UpdatePerson(r.Context(), id, details)
	personResult(w, 200, person, err)
}

func (s *Server) setFace(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok || !parseUpload(w, r) {
		return
	}
	defer r.MultipartForm.RemoveAll()
	embeddings, ok := s.embedSamples(w, r)
	if !ok {
		return
	}
	person, err := s.db.SetFace(r.Context(), id, faces.Model, embeddings)
	personResult(w, 200, person, err)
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

func (s *Server) deletePerson(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	err := s.db.DeletePerson(r.Context(), id)
	switch {
	case errors.Is(err, database.ErrNotFound):
		fail(w, http.StatusNotFound, "This employee could not be found.")
	case errors.Is(err, database.ErrOnShift):
		fail(w, http.StatusConflict, "This employee is checked in right now. Check them out before deleting them.")
	case err != nil:
		internal(w, err)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

func (s *Server) restorePerson(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	person, err := s.db.RestorePerson(r.Context(), id)
	personResult(w, 200, person, err)
}

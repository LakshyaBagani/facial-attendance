package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"os"
	"os/signal"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
	_ "time/tzdata"

	"present/internal/database"
	"present/internal/faces"
	"present/internal/server"
)

func main() {
	if err := run(); err != nil {
		slog.Error("present stopped", "error", err)
		os.Exit(1)
	}
}

func run() error {
	required := []string{"DATABASE_URL", "ADMIN_PASSWORD", "ORT_LIBRARY", "YUNET_MODEL", "SFACE_MODEL"}
	for _, key := range required {
		if os.Getenv(key) == "" {
			return fmt.Errorf("%s is required", key)
		}
	}
	if len(os.Getenv("ADMIN_PASSWORD")) < 12 {
		return errors.New("ADMIN_PASSWORD must be at least 12 characters")
	}
	username := strings.TrimSpace(setting("ADMIN_USERNAME", "admin"))
	if username == "" || len(username) > 100 {
		return errors.New("ADMIN_USERNAME must be between 1 and 100 characters")
	}
	threshold, err := number("MATCH_THRESHOLD", "0.48", 0, 1)
	if err != nil {
		return err
	}
	margin, err := number("MATCH_MARGIN", "0.06", 0, 1)
	if err != nil {
		return err
	}
	zone, err := time.LoadLocation(setting("BUSINESS_TIMEZONE", "Asia/Kolkata"))
	if err != nil || zone == time.Local {
		return errors.New("BUSINESS_TIMEZONE must be a time zone name such as Asia/Kolkata")
	}
	currency := setting("CURRENCY", "INR")
	if !regexp.MustCompile(`^[A-Z]{3}$`).MatchString(currency) {
		return errors.New("CURRENCY must be a three-letter code such as INR")
	}
	origin := strings.TrimRight(setting("APP_ORIGIN", "http://localhost:3000"), "/")
	startup, cancelStartup := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancelStartup()
	db, err := database.Open(startup, os.Getenv("DATABASE_URL"), zone)
	if err != nil {
		return err
	}
	defer db.Close()

	engine, err := faces.New(os.Getenv("ORT_LIBRARY"), os.Getenv("YUNET_MODEL"), os.Getenv("SFACE_MODEL"))
	if err != nil {
		return err
	}
	defer engine.Close()

	addr := setting("API_ADDR", "127.0.0.1:8080")
	if os.Getenv("API_ADDR") == "" && os.Getenv("PORT") != "" {
		addr = ":" + os.Getenv("PORT")
	}
	api := &http.Server{
		Addr: addr,
		Handler: server.New(db, engine, server.Config{
			AdminUsername: username, AdminPassword: os.Getenv("ADMIN_PASSWORD"), Origin: origin,
			SecureCookie: strings.HasPrefix(origin, "https://"), Threshold: threshold, Margin: margin,
			Zone: zone, Currency: currency,
		}),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      25 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    16 << 10,
	}

	signals, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	closed := make(chan error, 1)
	go func() {
		slog.Info("face models ready", "listen", api.Addr)
		closed <- api.ListenAndServe()
	}()

	select {
	case err := <-closed:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
		return nil
	case <-signals.Done():
		deadline, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		return api.Shutdown(deadline)
	}
}

func setting(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func number(key, fallback string, min, max float64) (float64, error) {
	value, err := strconv.ParseFloat(setting(key, fallback), 64)
	if err != nil || math.IsNaN(value) || value <= min || value >= max {
		return 0, fmt.Errorf("%s must be between %g and %g", key, min, max)
	}
	return value, nil
}

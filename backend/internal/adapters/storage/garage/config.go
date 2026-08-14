package garage

import (
	"fmt"
	"os"
	"strconv"
	"time"
)

type Config struct {
	HTTPPort           string
	DatabaseURL        string
	GarageEndpoint     string
	GarageAccessKey    string
	GarageSecretKey    string
	GarageBucket       string
	GarageRegion       string
	LogLevel           string
	SitePassword       string
	AccessCookieSecret string
	AlbumAccessFile    string
	ShutdownTimeout    time.Duration
}

func FromEnv() (Config, error) {
	shutdown, err := durationOrDefault("AUTH_SHUTDOWN_TIMEOUT_SECONDS", 10*time.Second)
	if err != nil {
		return Config{}, err
	}

	cfg := Config{
		HTTPPort:           valueOrDefault("AUTH_HTTP_PORT", "4000"),
		DatabaseURL:        valueOrDefault("AUTH_DATABASE_URL", "postgres://auth:auth@db:5432/auth?sslmode=disable"),
		GarageEndpoint:     valueOrDefault("GARAGE_S3_ENDPOINT", "http://garage:3900"),
		GarageAccessKey:    os.Getenv("GARAGE_ACCESS_KEY"),
		GarageSecretKey:    os.Getenv("GARAGE_SECRET_KEY"),
		GarageBucket:       valueOrDefault("GARAGE_BUCKET", "photos"),
		GarageRegion:       valueOrDefault("GARAGE_S3_REGION", "garage"),
		LogLevel:           valueOrDefault("AUTH_LOG_LEVEL", "info"),
		SitePassword:       os.Getenv("SITE_PASSWORD"),
		AccessCookieSecret: os.Getenv("ACCESS_COOKIE_SECRET"),
		AlbumAccessFile:    valueOrDefault("ALBUM_ACCESS_CONFIG", "/config/album-access.json"),
		ShutdownTimeout:    shutdown,
	}

	if cfg.GarageAccessKey == "" || cfg.GarageSecretKey == "" || cfg.SitePassword == "" || cfg.AccessCookieSecret == "" {
		return Config{}, fmt.Errorf("GARAGE_ACCESS_KEY, GARAGE_SECRET_KEY, SITE_PASSWORD, and ACCESS_COOKIE_SECRET are required")
	}
	if len(cfg.AccessCookieSecret) < 32 {
		return Config{}, fmt.Errorf("ACCESS_COOKIE_SECRET must be at least 32 characters")
	}

	return cfg, nil
}

func valueOrDefault(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func durationOrDefault(key string, fallback time.Duration) (time.Duration, error) {
	value := os.Getenv(key)
	if value == "" {
		return fallback, nil
	}

	seconds, err := strconv.Atoi(value)
	if err != nil {
		return 0, fmt.Errorf("invalid %s: %v", key, err)
	}
	return time.Duration(seconds) * time.Second, nil
}

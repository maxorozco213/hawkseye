package garage

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"time"
)

type Client struct {
	endpoint string
	access   string
	secret   string
	logger   *slog.Logger
	client   *http.Client
}

func NewClient(endpoint, access, secret string, logger *slog.Logger) *Client {
	return &Client{
		endpoint: endpoint,
		access:   access,
		secret:   secret,
		logger:   logger,
		client: &http.Client{
			Timeout: 3 * time.Second,
		},
	}
}

func (c *Client) Health(ctx context.Context) error {
	if c.endpoint == "" {
		return errors.New("garage endpoint missing")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.endpoint, nil)
	if err != nil {
		return fmt.Errorf("build health request: %w", err)
	}

	resp, err := c.client.Do(req)
	if err != nil {
		return fmt.Errorf("garage unreachable: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode >= 500 {
		return fmt.Errorf("garage unhealthy: %s", resp.Status)
	}
	return nil
}

func (c *Client) PutObject(context.Context, string, string, []byte) error {
	c.logger.Info("garage PutObject placeholder")
	return errors.New("garage put object not implemented")
}

func (c *Client) DeleteObject(context.Context, string, string) error {
	c.logger.Info("garage DeleteObject placeholder")
	return errors.New("garage delete object not implemented")
}

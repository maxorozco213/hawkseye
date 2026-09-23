package postgres

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"fmt"
	"io"
	"testing"

	"photo-portfolio/auth/internal/core/models"
)

func TestBeginGenerationBindsGenerationID(t *testing.T) {
	conn := &generationTestConn{generationID: "generation-regression"}
	db := sql.OpenDB(generationTestConnector{conn})
	t.Cleanup(func() { db.Close() })
	repository := &Repository{db: db}
	if err := repository.BeginGeneration(context.Background(), models.Generation{
		ID: conn.generationID, Fingerprint: "fingerprint", ExpectedPhotos: 1,
	}); err != nil {
		t.Fatalf("begin generation: %v", err)
	}
	if !conn.inserted {
		t.Fatal("generation was not inserted")
	}
}

type generationTestConnector struct{ conn *generationTestConn }

func (c generationTestConnector) Connect(context.Context) (driver.Conn, error) { return c.conn, nil }
func (c generationTestConnector) Driver() driver.Driver                        { return generationTestDriver{} }

type generationTestDriver struct{}

func (generationTestDriver) Open(string) (driver.Conn, error) {
	return nil, fmt.Errorf("use connector")
}

type generationTestConn struct {
	generationID string
	inserted     bool
}

func (*generationTestConn) Prepare(string) (driver.Stmt, error) {
	return nil, fmt.Errorf("unexpected prepare")
}
func (*generationTestConn) Close() error { return nil }
func (*generationTestConn) Begin() (driver.Tx, error) {
	return nil, fmt.Errorf("unexpected transaction")
}
func (c *generationTestConn) QueryContext(_ context.Context, _ string, args []driver.NamedValue) (driver.Rows, error) {
	if len(args) != 1 || args[0].Value != c.generationID {
		return nil, fmt.Errorf("generation lookup arguments = %v, want generation ID %q", args, c.generationID)
	}
	return generationTestRows{}, nil
}
func (c *generationTestConn) ExecContext(_ context.Context, _ string, args []driver.NamedValue) (driver.Result, error) {
	if len(args) != 8 || args[0].Value != c.generationID {
		return nil, fmt.Errorf("unexpected generation insert arguments: %v", args)
	}
	c.inserted = true
	return driver.RowsAffected(1), nil
}

type generationTestRows struct{}

func (generationTestRows) Columns() []string {
	return []string{"status", "fingerprint", "scope_path", "generation_mode", "expected_catalog_revision", "expected_deletions"}
}
func (generationTestRows) Close() error              { return nil }
func (generationTestRows) Next([]driver.Value) error { return io.EOF }

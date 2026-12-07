//go:build unix

package store

import (
	"io/fs"
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

// MakePrivate tightens a directory left open (by an older keeper or a
// loose umask) and the files and directories in it.
func TestMakePrivate_TightensAnExistingDirectory(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "data")
	if err := os.MkdirAll(filepath.Join(dir, "sub"), 0o755); err != nil {
		t.Fatal(err)
	}

	for name, perm := range map[string]fs.FileMode{"OPTIONS": 0o644, "000001.log": 0o666, "sub/x": 0o640} {
		if err := os.WriteFile(filepath.Join(dir, name), nil, perm); err != nil {
			t.Fatal(err)
		}

		if err := os.Chmod(filepath.Join(dir, name), perm); err != nil { // whatever the umask
			t.Fatal(err)
		}
	}

	if err := os.Chmod(dir, 0o755); err != nil {
		t.Fatal(err)
	}

	if err := MakePrivate(dir); err != nil {
		t.Fatal(err)
	}

	assertPrivate(t, dir, 2)

	// Already private: nothing to do, no error.
	if err := MakePrivate(dir); err != nil {
		t.Fatal(err)
	}
}

func TestMakePrivate_CreatesTheDirectory(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "a", "b")

	if err := MakePrivate(dir); err != nil {
		t.Fatal(err)
	}

	assertPrivate(t, dir, 1)

	if err := MakePrivate(""); err == nil {
		t.Fatal("an empty directory name was accepted")
	}

	file := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}

	if err := MakePrivate(filepath.Join(file, "data")); err == nil {
		t.Fatal("a directory under a file was accepted")
	}
}

// The store's own files are private whatever the umask.
func TestOpen_CreatesPrivateFiles(t *testing.T) {
	old := syscall.Umask(0o022)

	t.Cleanup(func() { syscall.Umask(old) })

	dir := filepath.Join(t.TempDir(), "data")
	s := open(t, dir)

	if _, err := s.Secret(); err != nil {
		t.Fatal(err)
	}

	if err := s.Close(); err != nil {
		t.Fatal(err)
	}

	assertPrivate(t, dir, 2)
}

// assertPrivate fails unless dir and everything in it (at least atLeast
// entries, dir included) is closed to its group and others.
func assertPrivate(t *testing.T, dir string, atLeast int) {
	t.Helper()

	n := 0

	err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}

		info, err := d.Info()
		if err != nil {
			return err
		}

		if perm := info.Mode().Perm(); perm&0o077 != 0 {
			t.Errorf("%s: mode %#o", path, perm)
		}

		n++

		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	if n < atLeast {
		t.Fatalf("only %d entries under %s", n, dir)
	}
}

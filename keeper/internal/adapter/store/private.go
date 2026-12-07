package store

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/cockroachdb/pebble/vfs"
)

// The store holds the challenge secret: its directory and files are kept
// private to the keeper's user.
const (
	privateDir  fs.FileMode = 0o700
	privateFile fs.FileMode = 0o600
)

// MakePrivate creates dir if needed and makes it private to the keeper's
// user: the directory (and any directory in it) 0700, its files at most
// 0600, whatever the umask or an older keeper left. It fails when dir is
// still open to its group or others afterwards (another owner, a file
// system that ignores modes).
func MakePrivate(dir string) error {
	if dir == "" {
		return errors.New("store directory is empty")
	}

	if err := os.MkdirAll(dir, privateDir); err != nil {
		return fmt.Errorf("store directory: %w", err)
	}

	err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}

		info, err := d.Info()
		if err != nil {
			return err
		}

		switch {
		case path == dir || d.IsDir():
			return chmodIfOpen(path, info.Mode(), privateDir)
		case info.Mode().IsRegular():
			return chmodIfOpen(path, info.Mode(), info.Mode().Perm()&privateFile)
		}

		return nil // symlinks and the like are left alone
	})
	if err != nil {
		return fmt.Errorf("make store directory %s private: %w", dir, err)
	}

	info, err := os.Stat(dir)
	if err != nil {
		return fmt.Errorf("store directory: %w", err)
	}

	if perm := info.Mode().Perm(); perm&0o077 != 0 {
		return fmt.Errorf("store directory %s still has mode %#o after chmod %#o", dir, perm, privateDir)
	}

	return nil
}

// chmodIfOpen sets path to perm when its mode is not perm already.
func chmodIfOpen(path string, mode, perm fs.FileMode) error {
	if mode.Perm() == perm {
		return nil
	}

	return os.Chmod(path, perm)
}

// privateFS is the default pebble file system, but every file it creates
// is 0600 and every directory 0700, whatever the umask.
type privateFS struct{ vfs.FS }

var _ vfs.FS = privateFS{}

func (p privateFS) Create(name string) (vfs.File, error) {
	return private(p.FS.Create(name))(name)
}

func (p privateFS) OpenReadWrite(name string, opts ...vfs.OpenOption) (vfs.File, error) {
	return private(p.FS.OpenReadWrite(name, opts...))(name)
}

func (p privateFS) ReuseForWrite(oldname, newname string) (vfs.File, error) {
	return private(p.FS.ReuseForWrite(oldname, newname))(newname)
}

func (p privateFS) MkdirAll(dir string, _ os.FileMode) error {
	return p.FS.MkdirAll(dir, privateDir)
}

func (p privateFS) Lock(name string) (io.Closer, error) {
	c, err := p.FS.Lock(name)
	if err != nil {
		return nil, err
	}

	if err := os.Chmod(name, privateFile); err != nil {
		return nil, errors.Join(err, c.Close())
	}

	return c, nil
}

// private returns a func that makes the file a call just opened 0600 (and
// closes it when that fails).
func private(f vfs.File, err error) func(name string) (vfs.File, error) {
	return func(name string) (vfs.File, error) {
		if err != nil {
			return f, err
		}

		if chmodErr := os.Chmod(name, privateFile); chmodErr != nil {
			return nil, errors.Join(chmodErr, f.Close())
		}

		return f, nil
	}
}

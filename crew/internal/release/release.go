// Package release installs binaries from crew's GitHub releases: crew itself
// on `crew update`, and the server, which rides the same tag.
package release

import (
	"archive/tar"
	"compress/gzip"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	osexec "os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/FurlanLuka/crew/crew/internal/config"
	"github.com/FurlanLuka/crew/crew/internal/debug"
)

// Base is a var so tests serve archives from a local server.
var Base = "https://github.com/" + config.Repo + "/releases/download"

var client = &http.Client{Timeout: 10 * time.Minute}

// AssetURL is where an archive of a release lives: <name>_<version>_<os>_<arch>.tar.gz,
// the GoReleaser layout voiceos/scripts/build-release.ts follows too.
func AssetURL(name, version, goos, goarch string) string {
	return fmt.Sprintf("%s/v%s/%s_%s_%s_%s.tar.gz", Base, version, name, version, goos, goarch)
}

// InstallBinary downloads the archive at url and puts its entry at target.
// On any failure target is left as it was and nothing is left beside it.
func InstallBinary(url, entry, target string) error {
	debug.Log("release", "download %s", url)
	resp, err := client.Get(url)
	if err != nil {
		debug.Log("release", "download failed: %v", err)
		return fmt.Errorf("downloading %s: %w", entry, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		debug.Log("release", "download failed: %d", resp.StatusCode)
		return fmt.Errorf("downloading %s: %s answered %d (no build for %s/%s in that release?)", entry, url, resp.StatusCode, runtime.GOOS, runtime.GOARCH)
	}

	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return err
	}
	// Staged beside the target and renamed over it: macOS kills a binary whose
	// file is rewritten in place, and the same directory keeps the rename on
	// one filesystem.
	staged := target + ".new"
	if err := extractEntry(resp.Body, entry, staged); err != nil {
		os.Remove(staged)
		debug.Log("release", "extract failed: %v", err)
		return fmt.Errorf("unpacking %s: %w", entry, err)
	}
	if err := swapIn(staged, target); err != nil {
		return fmt.Errorf("installing %s: %w", entry, err)
	}
	debug.Log("release", "installed %s at %s", entry, target)
	return nil
}

// InstallFile puts a binary already on disk at target the same way a
// download is installed: copied beside it, signed, renamed over it. What crew
// restore reinstalls a backup's binaries with — offline, and for a dev build
// no release has.
func InstallFile(src, target string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return err
	}
	staged := target + ".new"
	out, err := os.OpenFile(staged, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o755)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	if closeErr := out.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		os.Remove(staged)
		return err
	}
	if err := swapIn(staged, target); err != nil {
		return err
	}
	debug.Log("release", "installed %s at %s", src, target)
	return nil
}

// swapIn signs a staged binary and renames it over target. Signed before the
// swap: an unsigned binary in place would pass for installed and be killed
// at start. A failure removes the staged file and leaves target as it was.
func swapIn(staged, target string) error {
	if err := Sign(staged); err != nil {
		os.Remove(staged)
		return err
	}
	if err := os.Rename(staged, target); err != nil {
		os.Remove(staged)
		return err
	}
	return nil
}

func extractEntry(archive io.Reader, entry, dest string) error {
	gz, err := gzip.NewReader(archive)
	if err != nil {
		return err
	}
	defer gz.Close()
	tr := tar.NewReader(gz)
	for {
		header, err := tr.Next()
		if errors.Is(err, io.EOF) {
			return fmt.Errorf("no %s in the archive", entry)
		}
		if err != nil {
			return err
		}
		if header.Typeflag != tar.TypeReg || filepath.Base(header.Name) != entry {
			continue
		}
		out, err := os.OpenFile(dest, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o755)
		if err != nil {
			return err
		}
		if _, err := io.Copy(out, tr); err != nil {
			out.Close()
			return err
		}
		return out.Close()
	}
}

// Sign is a var so tests install plain files on a Mac.
var Sign = signAdHoc

// signAdHoc: a binary built on another machine carries no signature this Mac
// accepts; an ad-hoc one lets it run.
func signAdHoc(path string) error {
	if runtime.GOOS != "darwin" {
		return nil
	}
	debug.Log("release", "codesign --force --sign - %s", path)
	if out, err := osexec.Command("codesign", "--force", "--sign", "-", path).CombinedOutput(); err != nil {
		debug.Log("release", "codesign failed: %v: %s", err, out)
		return fmt.Errorf("signing %s: %v", filepath.Base(path), err)
	}
	return nil
}

// IsDevBuild: a build from source — plain "dev", or "dev-<sha>" from crew server
// dev push. There is no release to update to or from. Pure.
func IsDevBuild(version string) bool {
	return version == "dev" || strings.HasPrefix(version, "dev-")
}

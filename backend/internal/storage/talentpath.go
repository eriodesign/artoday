package storage

import (
	"path/filepath"
	"strconv"
	"strings"

	"creator-backend/internal/pubid"
)

// Private talent files live under /storage/private/talents/{talent}/…
// New directories use pubid.Encode to hide numeric keys. Legacy and local development files may still use numeric directories.
// Reading, signing, ownership checks and deletion support both formats.

// TalentURLPrefix is the URL prefix of every talent's private files.
const TalentURLPrefix = PrivatePrefix + "talents/"

// TalentDir is the storage subdirectory (relative to the storage root) where
// new private files of a talent are written: private/talents/{pubid}.
func TalentDir(id int64) string {
	return "private/talents/" + pubid.Encode(id)
}

// LegacyTalentDir is the numeric directory used before public ids.
func LegacyTalentDir(id int64) string {
	return "private/talents/" + strconv.FormatInt(id, 10)
}

// TalentURLPrefixes are the URL prefixes (with trailing slash) under which a
// talent's files may live: the public-id directory and the legacy numeric one.
func TalentURLPrefixes(id int64) []string {
	return []string{"/storage/" + TalentDir(id) + "/", "/storage/" + LegacyTalentDir(id) + "/"}
}

// IsTalentFile reports whether urlPath (query ignored) is a private file of talent id.
func IsTalentFile(urlPath string, id int64) bool {
	if id <= 0 {
		return false
	}
	p := stripQuery(urlPath)
	for _, pre := range TalentURLPrefixes(id) {
		if strings.HasPrefix(p, pre) {
			return true
		}
	}
	return false
}

// TalentIDFromPrivatePath parses /storage/private/talents/{talent}/… where
// {talent} is a public id or a legacy number. The query string is ignored.
func TalentIDFromPrivatePath(urlPath string) (int64, bool) {
	rest, ok := strings.CutPrefix(stripQuery(urlPath), TalentURLPrefix)
	if !ok {
		return 0, false
	}
	seg, _, found := strings.Cut(rest, "/")
	if !found || seg == "" {
		return 0, false
	}
	if id, ok := pubid.Parse(seg); ok {
		return id, true
	}
	// A legacy numeric directory that happens to be 9 digits long (Parse treats
	// every 9-character segment as a public id).
	if len(seg) == pubid.Len && strings.Trim(seg, "0123456789") == "" {
		if id, err := strconv.ParseInt(seg, 10, 64); err == nil && id > 0 {
			return id, true
		}
	}
	return 0, false
}

// TalentDiskDirs are the absolute directories holding a talent's files (both layouts).
func (s *Service) TalentDiskDirs(id int64) []string {
	return []string{filepath.Join(s.BaseDir, TalentDir(id)), filepath.Join(s.BaseDir, LegacyTalentDir(id))}
}

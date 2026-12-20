package skills

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"creator-backend/internal/pubid"
)

type ListFilter struct {
	Scope           string // all | system | user
	Category        string
	Query           string
	OnlyEnabled     bool
	IncludeDisabled bool // admin-only: include globally disabled system skills
	IsAdmin         bool
}

const selectSkillCols = `
	s.id, s.scope, s.user_id, s.slug, s.name, s.description, s.category,
	s.instructions, s.trigger_mode, s.triggers_json, s.examples_json, s.config_json,
	s.enabled, COALESCE(p.enabled, 1) AS pref_enabled, COALESCE(p.pinned, 0) AS pref_pinned,
	s.sort_order, s.use_count, s.version,
	DATE_FORMAT(s.created_at, '%Y-%m-%d %H:%i:%s') AS created_at,
	DATE_FORMAT(s.updated_at, '%Y-%m-%d %H:%i:%s') AS updated_at
`

func scanSkillRow(scanner interface{ Scan(...any) error }, viewerID int64, isAdmin bool) (Skill, error) {
	var (
		rawID, ownerID                                                int64
		scope, slug, name, desc, cat, instr, tm, createdAt, updatedAt string
		triggersRaw, examplesRaw, configRaw                           sql.NullString
		globalEnabled, prefEnabled, prefPinned                        int
		sortOrder, useCount, version                                  int
	)
	err := scanner.Scan(
		&rawID, &scope, &ownerID, &slug, &name, &desc, &cat,
		&instr, &tm, &triggersRaw, &examplesRaw, &configRaw,
		&globalEnabled, &prefEnabled, &prefPinned,
		&sortOrder, &useCount, &version, &createdAt, &updatedAt,
	)
	if err != nil {
		return Skill{}, err
	}

	triggers := []string{}
	if triggersRaw.Valid && triggersRaw.String != "" {
		_ = json.Unmarshal([]byte(triggersRaw.String), &triggers)
	}
	examples := []string{}
	if examplesRaw.Valid && examplesRaw.String != "" {
		_ = json.Unmarshal([]byte(examplesRaw.String), &examples)
	}
	var cfg SkillConfig
	if configRaw.Valid && configRaw.String != "" {
		_ = json.Unmarshal([]byte(configRaw.String), &cfg)
	}

	effectiveEnabled := globalEnabled == 1
	if scope == ScopeSystem {
		effectiveEnabled = globalEnabled == 1 && prefEnabled == 1
	}
	editable := (scope == ScopeUser && ownerID == viewerID) || (scope == ScopeSystem && isAdmin)

	return Skill{
		ID:            pubid.ID(rawID),
		Scope:         scope,
		OwnerID:       ownerID,
		Slug:          slug,
		Name:          name,
		Description:   desc,
		Category:      cat,
		Instructions:  instr,
		TriggerMode:   tm,
		Triggers:      triggers,
		Examples:      examples,
		Config:        cfg,
		Enabled:       effectiveEnabled,
		GlobalEnabled: globalEnabled == 1,
		Pinned:        prefPinned == 1,
		SortOrder:     sortOrder,
		UseCount:      useCount,
		Version:       version,
		Editable:      editable,
		CreatedAt:     createdAt,
		UpdatedAt:     updatedAt,
	}, nil
}

// ListForUser lists visible skills for a user (platform system skills merged
// with per-user enabled/pinned preferences + the user's own account skills).
func ListForUser(ctx context.Context, db *sql.DB, userID int64, f ListFilter) ([]Skill, error) {
	if db == nil {
		return []Skill{}, nil
	}
	where := []string{}
	args := []any{userID}

	switch strings.ToLower(strings.TrimSpace(f.Scope)) {
	case ScopeSystem:
		if f.IncludeDisabled && f.IsAdmin {
			where = append(where, "s.scope = 'system'")
		} else {
			where = append(where, "s.scope = 'system' AND s.enabled = 1")
		}
	case ScopeUser:
		where = append(where, "s.scope = 'user' AND s.user_id = ?")
		args = append(args, userID)
	default:
		if f.IncludeDisabled && f.IsAdmin {
			where = append(where, "(s.scope = 'system' OR (s.scope = 'user' AND s.user_id = ?))")
		} else {
			where = append(where, "((s.scope = 'system' AND s.enabled = 1) OR (s.scope = 'user' AND s.user_id = ?))")
		}
		args = append(args, userID)
	}

	if f.Category != "" && f.Category != "all" {
		where = append(where, "s.category = ?")
		args = append(args, f.Category)
	}
	if f.OnlyEnabled {
		where = append(where, "s.enabled = 1 AND (s.scope = 'user' OR COALESCE(p.enabled, 1) = 1)")
	}
	if q := strings.TrimSpace(f.Query); q != "" {
		like := "%" + likeEscape(q) + "%"
		where = append(where, "(s.name LIKE ? ESCAPE '\\\\' OR s.slug LIKE ? ESCAPE '\\\\' OR s.description LIKE ? ESCAPE '\\\\' OR CAST(COALESCE(s.triggers_json, '') AS CHAR) LIKE ? ESCAPE '\\\\')")
		args = append(args, like, like, like, like)
	}

	query := `SELECT ` + selectSkillCols + `
		FROM ai_skills s
		LEFT JOIN ai_user_skill_prefs p ON p.skill_id = s.id AND p.user_id = ?
		WHERE ` + strings.Join(where, " AND ") + `
		ORDER BY COALESCE(p.pinned, 0) DESC,
		         CASE WHEN s.scope = 'user' THEN 0 ELSE 1 END ASC,
		         s.sort_order ASC,
		         s.use_count DESC,
		         s.updated_at DESC,
		         s.id DESC`

	rows, err := db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := []Skill{}
	for rows.Next() {
		sk, err := scanSkillRow(rows, userID, f.IsAdmin)
		if err == nil {
			out = append(out, sk)
		}
	}
	return out, nil
}

// GetByID returns a single skill if visible to viewerID (either system skill
// or owned by viewerID). Non-admins cannot view globally disabled system skills.
func GetByID(ctx context.Context, db *sql.DB, skillID, viewerID int64, isAdmin bool) (Skill, error) {
	if db == nil || skillID <= 0 {
		return Skill{}, NotFound("未找到对应的 Skill")
	}
	row := db.QueryRowContext(ctx, `SELECT `+selectSkillCols+`
		FROM ai_skills s
		LEFT JOIN ai_user_skill_prefs p ON p.skill_id = s.id AND p.user_id = ?
		WHERE s.id = ? LIMIT 1`, viewerID, skillID)
	sk, err := scanSkillRow(row, viewerID, isAdmin)
	if err == sql.ErrNoRows {
		return Skill{}, NotFound("未找到对应的 Skill")
	}
	if err != nil {
		return Skill{}, err
	}
	if sk.Scope == ScopeUser && sk.OwnerID != viewerID {
		return Skill{}, NotFound("未找到对应的 Skill")
	}
	if sk.Scope == ScopeSystem && !sk.GlobalEnabled && !isAdmin {
		return Skill{}, NotFound("未找到对应的 Skill")
	}
	return sk, nil
}

// Create inserts either a platform system skill (scope='system', ownerID=0)
// or a user account-level skill (scope='user', ownerID=uid).
func Create(ctx context.Context, db *sql.DB, scope string, ownerID, actorID int64, in UpsertInput, isAdmin bool) (Skill, error) {
	if scope != ScopeSystem && scope != ScopeUser {
		return Skill{}, BadInput("invalid_scope", "Skill 作用域无效")
	}
	if scope == ScopeSystem {
		ownerID = 0
	} else {
		var count int
		if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM ai_skills WHERE scope = 'user' AND user_id = ?`, ownerID).Scan(&count); err == nil && count >= UserSkillsMax {
			return Skill{}, BadInput("skill_limit_reached", fmt.Sprintf("账户级 Skill 最多保存 %d 个，请先删除不需要的 Skill", UserSkillsMax))
		}
	}

	fallback := fmt.Sprintf("skill-%d", time.Now().Unix()%100000)
	v, err := ValidateAndNormalize(in, fallback)
	if err != nil {
		return Skill{}, err
	}

	// Ensure unique slug within (scope, ownerID)
	var dup int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM ai_skills WHERE scope = ? AND user_id = ? AND slug = ?`, scope, ownerID, v.Slug).Scan(&dup); err == nil && dup > 0 {
		return Skill{}, Conflict("skill_slug_exists", fmt.Sprintf("指令标识 /%s 已存在，请换一个", v.Slug))
	}

	enabled := 1
	if v.Enabled != nil && !*v.Enabled {
		enabled = 0
	}
	sortOrder := 0
	if v.SortOrder != nil {
		sortOrder = *v.SortOrder
	}

	trigJSON, _ := json.Marshal(v.Triggers)
	exJSON, _ := json.Marshal(v.Examples)
	cfgJSON, _ := json.Marshal(v.Config)

	res, err := db.ExecContext(ctx, `
		INSERT INTO ai_skills
			(scope, user_id, slug, name, description, category, instructions, trigger_mode,
			 triggers_json, examples_json, config_json, enabled, sort_order, version, created_by, updated_by)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
		scope, ownerID, v.Slug, v.Name, v.Description, v.Category, v.Instructions, v.TriggerMode,
		string(trigJSON), string(exJSON), string(cfgJSON), enabled, sortOrder, actorID, actorID,
	)
	if err != nil {
		if strings.Contains(err.Error(), "Duplicate entry") {
			return Skill{}, Conflict("skill_slug_exists", fmt.Sprintf("指令标识 /%s 已存在，请换一个", v.Slug))
		}
		return Skill{}, err
	}
	id, _ := res.LastInsertId()
	return GetByID(ctx, db, id, actorID, isAdmin)
}

// Update updates a system skill (when scope='system') or a user's own skill (scope='user').
func Update(ctx context.Context, db *sql.DB, skillID int64, expectedScope string, ownerID, actorID int64, in UpsertInput, isAdmin bool) (Skill, error) {
	existing, err := GetByID(ctx, db, skillID, actorID, isAdmin)
	if err != nil {
		return Skill{}, err
	}
	if existing.Scope != expectedScope {
		return Skill{}, Forbidden("无权修改该作用域的 Skill")
	}
	if expectedScope == ScopeUser && existing.OwnerID != ownerID {
		return Skill{}, NotFound("未找到对应的 Skill")
	}

	v, err := ValidateAndNormalize(in, existing.Slug)
	if err != nil {
		return Skill{}, err
	}

	var dup int
	if err := db.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM ai_skills WHERE scope = ? AND user_id = ? AND slug = ? AND id <> ?`,
		existing.Scope, existing.OwnerID, v.Slug, skillID,
	).Scan(&dup); err == nil && dup > 0 {
		return Skill{}, Conflict("skill_slug_exists", fmt.Sprintf("指令标识 /%s 已存在，请换一个", v.Slug))
	}

	enabled := 0
	if existing.GlobalEnabled {
		enabled = 1
	}
	if v.Enabled != nil {
		if *v.Enabled {
			enabled = 1
		} else {
			enabled = 0
		}
	}
	sortOrder := existing.SortOrder
	if v.SortOrder != nil {
		sortOrder = *v.SortOrder
	}

	trigJSON, _ := json.Marshal(v.Triggers)
	exJSON, _ := json.Marshal(v.Examples)
	cfgJSON, _ := json.Marshal(v.Config)

	_, err = db.ExecContext(ctx, `
		UPDATE ai_skills
		SET slug = ?, name = ?, description = ?, category = ?, instructions = ?, trigger_mode = ?,
		    triggers_json = ?, examples_json = ?, config_json = ?, enabled = ?, sort_order = ?,
		    version = version + 1, updated_by = ?
		WHERE id = ?`,
		v.Slug, v.Name, v.Description, v.Category, v.Instructions, v.TriggerMode,
		string(trigJSON), string(exJSON), string(cfgJSON), enabled, sortOrder, actorID, skillID,
	)
	if err != nil {
		if strings.Contains(err.Error(), "Duplicate entry") {
			return Skill{}, Conflict("skill_slug_exists", fmt.Sprintf("指令标识 /%s 已存在，请换一个", v.Slug))
		}
		return Skill{}, err
	}
	return GetByID(ctx, db, skillID, actorID, isAdmin)
}

// Delete removes a skill and its preference rows.
func Delete(ctx context.Context, db *sql.DB, skillID int64, expectedScope string, ownerID int64) error {
	var res sql.Result
	var err error
	if expectedScope == ScopeSystem {
		res, err = db.ExecContext(ctx, `DELETE FROM ai_skills WHERE id = ? AND scope = 'system'`, skillID)
	} else {
		res, err = db.ExecContext(ctx, `DELETE FROM ai_skills WHERE id = ? AND scope = 'user' AND user_id = ?`, skillID, ownerID)
	}
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return NotFound("未找到对应的 Skill")
	}
	_, _ = db.ExecContext(ctx, `DELETE FROM ai_user_skill_prefs WHERE skill_id = ?`, skillID)
	return nil
}

// Fork clones any visible skill (typically a platform system skill) into an
// editable account-level copy owned by userID.
func Fork(ctx context.Context, db *sql.DB, skillID, userID int64, isAdmin bool) (Skill, error) {
	src, err := GetByID(ctx, db, skillID, userID, isAdmin)
	if err != nil {
		return Skill{}, err
	}
	slug := uniqueUserSlug(ctx, db, userID, src.Slug)
	enabled := true
	in := UpsertInput{
		Slug:         slug,
		Name:         src.Name + "（自定义）",
		Description:  src.Description,
		Category:     src.Category,
		Instructions: src.Instructions,
		TriggerMode:  src.TriggerMode,
		Triggers:     src.Triggers,
		Examples:     src.Examples,
		Config:       src.Config,
		Enabled:      &enabled,
	}
	return Create(ctx, db, ScopeUser, userID, userID, in, isAdmin)
}

func uniqueUserSlug(ctx context.Context, db *sql.DB, userID int64, base string) string {
	base = NormalizeSlug(base)
	if base == "" {
		base = "custom-skill"
	}
	candidates := []string{base}
	if len(base)+7 <= SlugMax {
		candidates = append(candidates, base+"-custom")
	}
	for i := 2; i <= 50; i++ {
		suf := fmt.Sprintf("-%d", i)
		prefix := base
		if len(prefix)+len(suf) > SlugMax {
			prefix = prefix[:SlugMax-len(suf)]
		}
		candidates = append(candidates, prefix+suf)
	}
	for _, c := range candidates {
		var n int
		if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM ai_skills WHERE scope = 'user' AND user_id = ? AND slug = ?`, userID, c).Scan(&n); err == nil && n == 0 {
			return c
		}
	}
	return fmt.Sprintf("skill-%d", time.Now().UnixNano()%1000000)
}

// SetPreference updates a user's personal enabled/pinned settings on a skill.
// - For system skills: writes to ai_user_skill_prefs without touching global enabled.
// - For own user skills: updates ai_skills.enabled (if provided) and ai_user_skill_prefs.pinned.
func SetPreference(ctx context.Context, db *sql.DB, skillID, userID int64, enabled *bool, pinned *bool, isAdmin bool) (Skill, error) {
	sk, err := GetByID(ctx, db, skillID, userID, isAdmin)
	if err != nil {
		return Skill{}, err
	}

	if sk.Scope == ScopeUser {
		if sk.OwnerID != userID {
			return Skill{}, Forbidden("无权修改他人的 Skill")
		}
		if enabled != nil {
			en := 0
			if *enabled {
				en = 1
			}
			// Do not bump updated_at when toggling enabled state
			if _, err := db.ExecContext(ctx, `UPDATE ai_skills SET enabled = ?, updated_at = updated_at WHERE id = ?`, en, skillID); err != nil {
				return Skill{}, err
			}
		}
		if pinned != nil {
			p := 0
			if *pinned {
				p = 1
			}
			_, err = db.ExecContext(ctx, `
				INSERT INTO ai_user_skill_prefs (user_id, skill_id, enabled, pinned)
				VALUES (?, ?, 1, ?)
				ON DUPLICATE KEY UPDATE pinned = VALUES(pinned)`, userID, skillID, p)
			if err != nil {
				return Skill{}, err
			}
		}
		return GetByID(ctx, db, skillID, userID, isAdmin)
	}

	// System skill: store per-user preference without mutating global row
	nextEnabled := 1
	if !sk.Enabled {
		nextEnabled = 0
	}
	if enabled != nil {
		if *enabled {
			nextEnabled = 1
		} else {
			nextEnabled = 0
		}
	}
	nextPinned := 0
	if sk.Pinned {
		nextPinned = 1
	}
	if pinned != nil {
		if *pinned {
			nextPinned = 1
		} else {
			nextPinned = 0
		}
	}
	_, err = db.ExecContext(ctx, `
		INSERT INTO ai_user_skill_prefs (user_id, skill_id, enabled, pinned)
		VALUES (?, ?, ?, ?)
		ON DUPLICATE KEY UPDATE enabled = VALUES(enabled), pinned = VALUES(pinned)`,
		userID, skillID, nextEnabled, nextPinned,
	)
	if err != nil {
		return Skill{}, err
	}
	return GetByID(ctx, db, skillID, userID, isAdmin)
}

// RecordUsage increments use_count without modifying updated_at.
func RecordUsage(ctx context.Context, db *sql.DB, ids []int64) {
	if db == nil || len(ids) == 0 {
		return
	}
	placeholders := make([]string, len(ids))
	args := make([]any, len(ids))
	for i, id := range ids {
		placeholders[i] = "?"
		args[i] = id
	}
	_, _ = db.ExecContext(ctx,
		`UPDATE ai_skills SET use_count = use_count + 1, updated_at = updated_at WHERE id IN (`+strings.Join(placeholders, ",")+`)`,
		args...,
	)
}

func likeEscape(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return r.Replace(s)
}

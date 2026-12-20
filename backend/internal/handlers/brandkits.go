package handlers

import (
	"database/sql"
	"encoding/json"
	"net/http"

	"creator-backend/internal/db"
	"creator-backend/internal/httpx"
	"creator-backend/internal/pubid"
)

func (a *App) ListBrandKits(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	rows, err := a.DB.QueryContext(r.Context(),
		`SELECT id, owner_id, project_id, name, primary_color, secondary_color, palette_json, fonts_json, logo_asset_id, voice_json, metadata_json, created_at, updated_at
		 FROM ai_brand_kits WHERE owner_id = ? ORDER BY updated_at DESC, id DESC`, uid)
	if err != nil {
		httpx.Error(w, "query_failed", http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	list := []map[string]any{}
	for rows.Next() {
		if row := scanBrandKit(rows); row != nil {
			list = append(list, row)
		}
	}
	httpx.OK(w, list)
}

func (a *App) CreateBrandKit(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	body := httpx.ReadJSONMap(r)
	name := strAny(body["name"])
	if name == "" {
		name = "Brand Kit"
	}
	var pid any
	if p := pubid.FromAny(body["project_id"]); p > 0 {
		pid = p
	}
	var logoID any
	if l := pubid.FromAny(body["logo_asset_id"]); l > 0 {
		logoID = l
	}
	res, err := a.DB.ExecContext(r.Context(),
		`INSERT INTO ai_brand_kits (owner_id, project_id, name, primary_color, secondary_color, palette_json, fonts_json, logo_asset_id, voice_json, metadata_json)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		uid, pid, name, nullEmpty(strAny(body["primary_color"])), nullEmpty(strAny(body["secondary_color"])),
		jsonOrNil(body["palette_json"]), jsonOrNil(body["fonts_json"]), logoID, jsonOrNil(body["voice_json"]), jsonOrNil(body["metadata_json"]),
	)
	if err != nil {
		httpx.Error(w, "create_failed", http.StatusInternalServerError)
		return
	}
	id, _ := res.LastInsertId()
	httpx.OK(w, a.loadBrandKit(r, id, uid), http.StatusCreated)
}

func (a *App) GetBrandKit(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	row := a.loadBrandKit(r, id, uid)
	if row == nil {
		httpx.Error(w, "brand_kit_not_found", http.StatusNotFound)
		return
	}
	httpx.OK(w, row)
}

func (a *App) UpdateBrandKit(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	if a.loadBrandKit(r, id, uid) == nil {
		httpx.Error(w, "brand_kit_not_found", http.StatusNotFound)
		return
	}
	body := httpx.ReadJSONMap(r)
	if s := strAny(body["name"]); s != "" {
		_, _ = a.DB.ExecContext(r.Context(), "UPDATE ai_brand_kits SET name = ? WHERE id = ? AND owner_id = ?", s, id, uid)
	}
	if _, ok := body["primary_color"]; ok {
		_, _ = a.DB.ExecContext(r.Context(), "UPDATE ai_brand_kits SET primary_color = ? WHERE id = ? AND owner_id = ?", nullEmpty(strAny(body["primary_color"])), id, uid)
	}
	if _, ok := body["secondary_color"]; ok {
		_, _ = a.DB.ExecContext(r.Context(), "UPDATE ai_brand_kits SET secondary_color = ? WHERE id = ? AND owner_id = ?", nullEmpty(strAny(body["secondary_color"])), id, uid)
	}
	if _, ok := body["palette_json"]; ok {
		_, _ = a.DB.ExecContext(r.Context(), "UPDATE ai_brand_kits SET palette_json = ? WHERE id = ? AND owner_id = ?", jsonOrNil(body["palette_json"]), id, uid)
	}
	if _, ok := body["fonts_json"]; ok {
		_, _ = a.DB.ExecContext(r.Context(), "UPDATE ai_brand_kits SET fonts_json = ? WHERE id = ? AND owner_id = ?", jsonOrNil(body["fonts_json"]), id, uid)
	}
	if _, ok := body["voice_json"]; ok {
		_, _ = a.DB.ExecContext(r.Context(), "UPDATE ai_brand_kits SET voice_json = ? WHERE id = ? AND owner_id = ?", jsonOrNil(body["voice_json"]), id, uid)
	}
	// Store channel, language, typography, talent, resolution, tone and default brand preferences in metadata_json.
	if _, ok := body["metadata_json"]; ok {
		_, _ = a.DB.ExecContext(r.Context(), "UPDATE ai_brand_kits SET metadata_json = ? WHERE id = ? AND owner_id = ?", jsonOrNil(body["metadata_json"]), id, uid)
	}
	httpx.OK(w, a.loadBrandKit(r, id, uid))
}

func (a *App) DeleteBrandKit(w http.ResponseWriter, r *http.Request) {
	uid := httpx.UserID(r)
	id := httpx.PathInt64(r, "id")
	_, _ = a.DB.ExecContext(r.Context(), "DELETE FROM ai_brand_kits WHERE id = ? AND owner_id = ?", id, uid)
	httpx.OK(w, map[string]any{"deleted": true})
}

func (a *App) loadBrandKit(r *http.Request, id, uid int64) map[string]any {
	rows, err := a.DB.QueryContext(r.Context(),
		`SELECT id, owner_id, project_id, name, primary_color, secondary_color, palette_json, fonts_json, logo_asset_id, voice_json, metadata_json, created_at, updated_at
		 FROM ai_brand_kits WHERE id = ? AND owner_id = ? LIMIT 1`, id, uid)
	if err != nil {
		return nil
	}
	defer rows.Close()
	if rows.Next() {
		return scanBrandKit(rows)
	}
	return nil
}

func scanBrandKit(rows *sql.Rows) map[string]any {
	var id, ownerID int64
	var pid, logoID sql.NullInt64
	var name, ca, ua string
	var pc, sc, pal, fonts, voice, meta sql.NullString
	if err := rows.Scan(&id, &ownerID, &pid, &name, &pc, &sc, &pal, &fonts, &logoID, &voice, &meta, &ca, &ua); err != nil {
		return nil
	}
	return map[string]any{
		"id": pubid.Of(id), "owner_id": pubid.Of(ownerID), "project_id": pubid.OfNull(pid), "name": name,
		"primary_color": db.NullStr(pc), "secondary_color": db.NullStr(sc),
		"palette_json": parseNullJSON(pal), "fonts_json": parseNullJSON(fonts),
		"logo_asset_id": pubid.OfNull(logoID), "voice_json": parseNullJSON(voice),
		"metadata_json": parseNullJSON(meta), "created_at": ca, "updated_at": ua,
	}
}

func parseNullJSON(ns sql.NullString) any {
	if !ns.Valid || ns.String == "" {
		return nil
	}
	var v any
	if err := json.Unmarshal([]byte(ns.String), &v); err != nil {
		return ns.String
	}
	return v
}

func jsonOrNil(v any) any {
	if v == nil {
		return nil
	}
	b, err := json.Marshal(v)
	if err != nil {
		return nil
	}
	return string(b)
}

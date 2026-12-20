package flowrun

import (
	"encoding/json"
	"strconv"
	"strings"

	"creator-backend/internal/pubid"
)

// 对外 id：运行在库里存内部 id（app_id 的 "talent:17"、meta / 节点参数里的 talent_id），
// 接口进出时转换——客户端发来的对外 id 在 Create 时换成内部 id，返回给前端的再换成对外 id（PublicAppID / PublicTalentIDs）。
// 这样库里的运行不依赖 APP_KEY，旧运行（存的本来就是数字）也一样处理。
// 例外：Value.TalentID 是 pubid.ID，序列化时就是对外 id（读取时数字和对外 id 都认）。

// appIDPrefixes are app ids that embed a database id ("talent:<id>").
var appIDPrefixes = []string{"talent:"}

// PublicAppID rewrites the database id inside an app id to its public id
// ("talent:17" → "talent:<pubid>"); other app ids are returned unchanged.
func PublicAppID(app string) string {
	for _, pre := range appIDPrefixes {
		if rest, ok := strings.CutPrefix(app, pre); ok {
			if id, ok := pubid.Parse(rest); ok {
				return pre + pubid.Encode(id)
			}
		}
	}
	return app
}

// InternalAppID is the inverse of PublicAppID (it also accepts the legacy numeric form).
func InternalAppID(app string) string {
	for _, pre := range appIDPrefixes {
		if rest, ok := strings.CutPrefix(app, pre); ok {
			if id, ok := pubid.Parse(rest); ok {
				return pre + strconv.FormatInt(id, 10)
			}
		}
	}
	return app
}

// PublicTalentIDs walks decoded JSON (maps / slices) and replaces numeric
// talent ids with public ids, in place; it returns v for convenience.
func PublicTalentIDs(v any) any {
	return pubid.PublicizeKeys(v, "talent_id")
}

// PublicJSON decodes a stored JSON blob (meta_json …) with talent ids made public.
func PublicJSON(b []byte) any {
	if len(b) == 0 || string(b) == "null" {
		return nil
	}
	var v any
	if err := json.Unmarshal(b, &v); err != nil {
		return json.RawMessage(b)
	}
	return PublicTalentIDs(v)
}

// internalTalentIDs rewrites talent ids in v (client input: public ids or
// legacy numbers) to plain database ids, in place.
func internalTalentIDs(v any) {
	switch x := v.(type) {
	case map[string]any:
		for k, val := range x {
			if k == "talent_id" {
				if id := pubid.FromAny(val); id > 0 {
					x[k] = id
				}
				continue
			}
			internalTalentIDs(val)
		}
	case []any:
		for _, it := range x {
			internalTalentIDs(it)
		}
	}
}

// normalizeIDs converts the ids a client sent in a run request to database ids
// before the run is stored.
func normalizeIDs(req *CreateRequest) {
	req.AppID = InternalAppID(req.AppID)
	internalTalentIDs(req.Meta)
	for i := range req.Graph.Nodes {
		internalTalentIDs(req.Graph.Nodes[i].Args)
	}
}

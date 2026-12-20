package flowrun

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"maps"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"

	"creator-backend/internal/agent"
	"creator-backend/internal/videoanalysis"
)

const (
	directorKey  = "viral_director"
	continuousAt = "viral_continuous_at"
)

var directorRequestID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)

func existingDirectorRun(ctx context.Context, q interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}, uid int64, req *CreateRequest) (int64, error) {
	var id, project int64
	err := q.QueryRowContext(ctx, `SELECT id,COALESCE(project_id,0) FROM ai_flow_runs
		WHERE user_id=? AND team_id IS NULL AND work_id IS NULL AND app_id='viral-video'
		AND client_request_id=? LIMIT 1`, uid, req.ClientRequestID).Scan(&id, &project)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	if project != req.ProjectID.Int64() {
		return 0, errors.New("生成请求与项目不匹配")
	}
	return id, nil
}

func (g *Graph) directorJoin() *Node {
	kind, ref := parseFrom(g.Outputs["final"])
	if join := g.node(ref); kind == "node" && join != nil && join.Tool == "concat_video" && join.Args[directorKey] == true {
		return join
	}
	return nil
}

func (g *Graph) directEditContinuationJoin() *Node {
	kind, ref := parseFrom(g.Outputs["final"])
	if join := g.node(ref); kind == "node" && join != nil && join.Tool == "concat_video" &&
		join.Args[directorKey] != true && join.Args["viral_shot_durations"] != nil && join.Args[continuousAt] != nil {
		return join
	}
	return nil
}

// Automatic handoffs are a property of the quoted edit. They carry no approval,
// clip URL or frame selector. A rerun can change the model and prompt but may
// neither enable a handoff nor redirect an existing one to another source.
func (g *Graph) directorLinks(overrides map[string]map[string]any) (map[string]takeContinuation, error) {
	join := g.directorJoin()
	rawJoin := g.directEditContinuationJoin()
	for _, patch := range overrides {
		for key := range patch {
			switch key {
			case directorKey, continuousAt, retakeOnceKey:
				return nil, errViralJoin
			case previewFirst, approveFirst, continuationKey, "viral_durations", "viral_shot_durations", "viral_transitions", "fps", "reference_roles", "reference_start", "reference_end", "mode", "reference_intent", "product_state", "raw":
				if join != nil || rawJoin != nil {
					return nil, errViralJoin
				}
			}
		}
	}
	for i := range g.Nodes {
		n := &g.Nodes[i]
		if _, ok := n.Args[continuousAt]; ok && n != join && n != rawJoin {
			return nil, errViralJoin
		}
		if value, ok := n.Args[directorKey]; ok && value != false && n != join {
			return nil, errViralJoin
		}
		if (join != nil || rawJoin != nil) && (n.Retry != nil || n.Gate != nil || n.Args[previewFirst] == true || n.Args[approveFirst] != nil || n.Args[continuationKey] != nil) {
			return nil, errViralJoin
		}
	}
	if join == nil && rawJoin == nil {
		return nil, nil
	}
	if rawJoin != nil {
		return g.directEditLinks(rawJoin)
	}
	lengths, err := viralDurations(join.Args["viral_durations"], joinClipCount(join))
	if err != nil {
		return nil, err
	}
	var at []float64
	if raw, err := json.Marshal(join.Args[continuousAt]); err != nil || json.Unmarshal(raw, &at) != nil || at == nil || len(at) >= len(lengths) {
		return nil, errViralJoin
	}
	if err := g.checkDirectorCast(join, len(lengths), len(at) > 0); err != nil {
		return nil, err
	}
	selected := map[string]any{}
	var elapsed float64
	i := 0
	for _, in := range join.Inputs {
		if in.Arg != "clips" {
			continue
		}
		// Match source seconds before rounding cumulative frame numbers.
		if i > 0 && len(at) > 0 && math.Abs(elapsed-at[0]) <= .005 {
			_, ref := parseFrom(in.From)
			selected[ref] = "tail"
			at = at[1:]
		}
		elapsed += lengths[i]
		i++
	}
	if len(at) > 0 {
		return nil, errViralJoin
	}
	return resolveContinuations(join, selected)
}

func (g *Graph) directEditLinks(join *Node) (map[string]takeContinuation, error) {
	lengths, err := viralShotDurations(join.Args["viral_shot_durations"], joinClipCount(join))
	if err != nil || len(lengths) < 2 {
		return nil, errViralJoin
	}
	var at []float64
	if raw, err := json.Marshal(join.Args[continuousAt]); err != nil || json.Unmarshal(raw, &at) != nil || at == nil || len(at) >= len(lengths) {
		return nil, errViralJoin
	}
	selected := map[string]any{}
	var elapsed float64
	i := 0
	for _, in := range join.Inputs {
		if in.Arg != "clips" {
			continue
		}
		kind, ref := parseFrom(in.From)
		video := g.node(ref)
		if kind != "node" || video == nil || video.Tool != "generate_video" || video.Args["raw"] != true {
			return nil, errViralJoin
		}
		var refVideos int
		var src string
		for _, wire := range video.Inputs {
			if wire.Arg == "reference_videos" {
				refVideos++
				src = wire.From
			}
		}
		if refVideos != 1 || src != "slot:ref_video" {
			return nil, errViralJoin
		}
		if i > 0 && len(at) > 0 && math.Abs(elapsed-at[0]) <= .005 {
			selected[ref] = "tail"
			at = at[1:]
		}
		elapsed += lengths[i]
		i++
	}
	if len(at) > 0 {
		return nil, errViralJoin
	}
	if len(selected) == 0 {
		return nil, nil
	}
	return resolveContinuationsForLengths(join, selected, lengths, join.Args["audio_mode"] != "generated")
}

// Handoffs are injected at execution time, so static graph edges do not
// carry their dependencies. Use the same closure for the quote and reset.
func (g *Graph) expandDirectorReset(reset map[string]bool) (bool, error) {
	if g.directorJoin() == nil && g.directEditContinuationJoin() == nil {
		return false, nil
	}
	links, err := g.directorLinks(nil)
	if err != nil {
		return false, err
	}
	before := len(reset)
	for {
		size := len(reset)
		for target, link := range links {
			if reset[link.previous] && !reset[target] {
				maps.Copy(reset, g.descendants(target))
			}
		}
		if len(reset) == size {
			return size != before, nil
		}
	}
}

func (g *Graph) checkDirectorCast(join *Node, takes int, linked bool) error {
	// The renderer and planner share the same image wires. Verify the shared
	// cast and setting across all takes here, including the supporting actor.
	// Pre-reveal ("before") takes omit slot:product and optionally use look_before.
	var shared, beforeShared []string
	var sharedRoles, beforeRoles string
	var renders, plans int
	for i := range g.Nodes {
		n := &g.Nodes[i]
		switch n.Tool {
		case "generate_video":
			renders++
		case "analyze_video":
			plans++
			if n.Args["mode"] != "r2v" || n.Args["reference_intent"] == "style" {
				return errViralJoin
			}
		case "generate_image":
			if n.Ref == "look" {
				if !usesPrimaryProduct(n) || numArg(n.Args["count"]) != 1 {
					return errViralJoin
				}
				continue
			}
			if n.Ref == "look_before" && n.Args["product_state"] == "before" {
				if usesPrimaryProduct(n) || numArg(n.Args["count"]) != 1 {
					return errViralJoin
				}
				continue
			}
			return errViralJoin
		case "concat_video":
			if n != join {
				return errViralJoin
			}
			continue
		case "talent_pack":
			continue
		default:
			return errViralJoin
		}
		var images []string
		for _, in := range n.Inputs {
			switch in.Arg {
			case "reference_images":
				if in.From == "slot:director_frame" || in.From == "slot:director_frame_before" {
					return agent.ErrVideoSourceOrder
				}
				images = append(images, in.From)
			case "video", "reference_videos":
				if in.From != "slot:ref_video" {
					return errViralJoin
				}
			}
		}
		csv, _ := n.Args["reference_roles"].(string)
		if n.Args["product_state"] == "before" {
			if usesPrimaryProduct(n) || beforeShared != nil && (csv != beforeRoles || !slices.Equal(beforeShared, images)) {
				return agent.ErrVideoSourceOrder
			}
			beforeShared, beforeRoles = images, csv
			continue
		}
		if !usesPrimaryProduct(n) || shared != nil && (csv != sharedRoles || !slices.Equal(shared, images)) {
			return agent.ErrVideoSourceOrder
		}
		shared, sharedRoles = images, csv
	}
	if plans != takes || renders != takes || shared == nil {
		return errViralJoin
	}
	roles := strings.Split(sharedRoles, ",")
	if len(roles) != len(shared) {
		return agent.ErrVideoSourceOrder
	}
	index := slices.IndexFunc(roles, func(r string) bool { return r == "look" || r == "continuity" })
	if index >= 0 || linked || g.node("look") != nil {
		look := g.node("look")
		if index < 1 || shared[index] != "node:look" || look == nil || look.Tool != "generate_image" {
			return agent.ErrVideoSourceOrder
		}
		// Shared stills exclude guests. A single composed take may include
		// the exact same supporting identity after the composition slot.
		var wanted, wires []string
		for j, role := range roles {
			if j == index || role == "supporting" || roles[index] == "look" && role != "product" && role != "presenter" {
				continue
			}
			wanted = append(wanted, role)
			wires = append(wires, shared[j])
		}
		var connected []string
		for _, in := range look.Inputs {
			if in.Arg == "reference_images" {
				connected = append(connected, in.From)
			}
		}
		// A source still guides the shared look only. It is not an extra
		// product, a presenter, or an image to send to the video model.
		if roles[index] == "continuity" && len(connected) > len(wires) && connected[len(wires)] == "slot:director_frame" {
			wanted = append(wanted, "composition")
			wires = append(wires, "slot:director_frame")
			if takes == 1 && len(connected) == len(wires)+1 && roles[len(roles)-1] == "supporting" {
				wanted = append(wanted, "supporting")
				wires = append(wires, shared[len(shared)-1])
			}
		}
		if look.Args["reference_roles"] != strings.Join(wanted, ",") || !slices.Equal(wires, connected) {
			return agent.ErrVideoSourceOrder
		}
	}
	if beforeLook := g.node("look_before"); beforeLook != nil {
		if beforeShared == nil || beforeLook.Tool != "generate_image" {
			return agent.ErrVideoSourceOrder
		}
		bRoles := strings.Split(beforeRoles, ",")
		if len(bRoles) != len(beforeShared) || bRoles[0] != "continuity" || beforeShared[0] != "node:look_before" {
			return agent.ErrVideoSourceOrder
		}
		var connected []string
		for _, in := range beforeLook.Inputs {
			if in.Arg == "reference_images" {
				connected = append(connected, in.From)
			}
		}
		bLookRoles, _ := beforeLook.Args["reference_roles"].(string)
		if len(connected) == 0 || len(strings.Split(bLookRoles, ",")) != len(connected) {
			return agent.ErrVideoSourceOrder
		}
	} else if beforeShared != nil {
		bRoles := strings.Split(beforeRoles, ",")
		if len(bRoles) != len(beforeShared) || slices.Contains(bRoles, "continuity") {
			return agent.ErrVideoSourceOrder
		}
	}
	return nil
}

// A plan can miss a jump cut or a transition. Check the *source* around
// the proposed boundary. Inconclusive evidence keeps the shared guide but
// drops the pose hint, rather than blending two different camera angles.
func sourceHandoff(ctx context.Context, path string, boundary float64) string {
	info, err := videoanalysis.Probe(ctx, path)
	const radius = 1.25
	if err != nil || !validEditVideo(info) || boundary < radius || boundary+radius > info.Duration {
		return "unmeasured"
	}
	for pass := 0; pass < 2; pass++ {
		track, err := videoanalysis.BuildTrackWindow(ctx, path, info, boundary-radius, 2*radius)
		if err != nil || track.FPS < 8 || float64(len(track.Thumbs)) < 2*track.FPS {
			return "unmeasured"
		}
		ambiguous := false
		for _, shot := range videoanalysis.DetectShots(track, videoanalysis.DetectOptions{Dissolve: true, MinShotSec: .18}) {
			if t := shot.Transition; t != nil && t.Start <= radius+.10 && t.End >= radius-.10 {
				return "source_cut"
			}
			if math.Abs(shot.Start-radius) <= .20 {
				if pass > 0 || shot.TransitionIn != "cut" || !sustainedMovement(track, shot.StartFrame) {
					return "source_cut"
				}
				ambiguous = true
			}
		}
		if !ambiguous {
			return ""
		}
		// A whip pan or sudden shake can look like a cut at full rate.
		// Require that the spike disappears on a second, coarser clock.
		info.FPS = track.FPS / 2
	}
	return "unmeasured"
}

func sustainedMovement(track *videoanalysis.FrameTrack, index int) bool {
	span := max(3, int(math.Round(.2*track.FPS)))
	if index < span+1 || len(track.PixDiff) <= index+span || track.HistDist[index] > .25 {
		return false
	}
	// Look for sustained activity on either side, excluding the peak.
	for _, side := range []int{-1, 1} {
		moving := 0
		for j := 1; j <= span; j++ {
			if track.PixDiff[index+j*side] > .5*track.PixDiff[index] {
				moving++
			}
		}
		if moving*4 >= span*3 {
			return true
		}
	}
	return false
}

func (s *Service) autoContinuationFrame(ctx context.Context, uid int64, in continuationInput, args map[string]any) (context.Context, float64, string) {
	check, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	boundary, _, err := agent.VideoReferenceWindow(args)
	if err != nil {
		return ctx, 0, "unmeasured"
	}
	source, err := s.verifiedEditSource(check, uid, in.source)
	if err != nil {
		return ctx, 0, "unmeasured"
	}
	if reason := sourceHandoff(check, source, boundary); reason != "" {
		return ctx, 0, reason
	}
	next, at, err := s.continuationFrame(ctx, uid, in)
	if err != nil {
		return ctx, 0, "frame_unavailable"
	}
	return next, at, ""
}

// The clip wires, not the order of nodes or their names, define the script.
// Only takes in the same continuous run need to wait for each other's lines.
type directorChapter struct {
	position, count   int
	start, end, total float64
	previous          string
}

func (g *Graph) directorChapters(links map[string]takeContinuation) map[string]directorChapter {
	join := g.directorJoin()
	if join == nil || joinClipCount(join) < 2 {
		return nil
	}
	lengths, err := viralDurations(join.Args["viral_durations"], joinClipCount(join))
	if err != nil {
		return nil
	}
	var total, offset float64
	for _, v := range lengths {
		total += v
	}
	chapters := make(map[string]directorChapter)
	var prevPlan, prevTake string
	for _, in := range join.Inputs {
		if in.Arg != "clips" {
			continue
		}
		_, ref := parseFrom(in.From)
		take := g.node(ref)
		if take == nil || take.Tool != "generate_video" {
			return nil
		}
		plan := ""
		for _, wire := range take.Inputs {
			if wire.Arg == "prompt_in" {
				if kind, key := parseFrom(wire.From); kind == "node" {
					plan = key
				}
			}
		}
		node := g.node(plan)
		if node == nil || node.Tool != "analyze_video" || chapters[plan].position != 0 {
			return nil
		}
		i := len(chapters)
		c := directorChapter{position: i + 1, count: len(lengths), start: offset, end: offset + lengths[i], total: total}
		if link, ok := links[ref]; ok && link.previous == prevTake {
			c.previous = prevPlan
		}
		chapters[plan] = c
		offset, prevPlan, prevTake = c.end, plan, ref
	}
	return chapters
}

func (c directorChapter) prepare(ctx context.Context, done map[string]*Step) context.Context {
	var script string
	if prior := done[c.previous]; prior != nil {
		script, _ = prior.Result["script"].(string)
	}
	return agent.WithVideoChapter(ctx, c.position, c.count, c.start, c.end, c.total, script)
}

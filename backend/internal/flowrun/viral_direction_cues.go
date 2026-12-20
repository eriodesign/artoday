package flowrun

import (
	"context"
	"fmt"
	"runtime"
	"strings"
	"time"

	"creator-backend/internal/agent"
)

// Raw pose tracks never cross the provider boundary. Share only timed,
// fixed-vocabulary instructions for this take, also used during repair.
type directorCuesKey struct{}

func (s *Service) planDirectorActions(ctx context.Context, uid int64, g *Graph, prior map[string]*Step) context.Context {
	edit, ok := ctx.Value(alignmentKey{}).(viralEdit)
	if !ok || !edit.director || (!edit.checkWind && !edit.duet) || !edit.review || runtime.GOOS != "darwin" {
		return ctx
	}
	for _, n := range g.Nodes {
		if n.Tool != "analyze_video" || prior[n.Ref] != nil {
			continue
		}
		limited, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		path, err := s.verifiedEditSource(limited, uid, edit.source)
		if err != nil {
			return ctx
		}
		select {
		case gestureSlot <- struct{}{}:
			defer func() { <-gestureSlot }()
		case <-limited.Done():
			return ctx
		}
		track := gestureTrack(limited, path)
		var events []gestureEvent
		if edit.duet {
			events = duetEvents(track)
		} else {
			events = gestureEvents(track)
		}
		if len(events) > 0 {
			return context.WithValue(ctx, directorCuesKey{}, events)
		}
		break
	}
	return ctx
}

func withDirectorActions(ctx context.Context, n *Node) context.Context {
	events, _ := ctx.Value(directorCuesKey{}).([]gestureEvent)
	if n.Tool != "analyze_video" || len(events) == 0 {
		return ctx
	}
	start, end, err := agent.VideoReferenceWindow(n.Args)
	if err != nil {
		return ctx
	}
	cues := directorMovementCues(events, start, end)
	if cues == "" {
		return ctx
	}
	return agent.WithVideoActions(ctx, cues)
}

func directorMovementCues(events []gestureEvent, start, end float64) string {
	var b strings.Builder
	for _, e := range events {
		a, z := gestureSec(e.start), gestureSec(e.end)
		cue := repairGestures[e.action]
		if cue == "" || z <= start || a >= end || z <= a {
			continue
		}
		if (e.action == duetTurns[0] || e.action == duetTurns[1]) && a >= start && z <= end {
			cue += fmt.Sprintf(", facing away at %.1fs and front again at %.1fs", gestureSec(e.peak)-start, z-start)
		}
		if a < start {
			cue = "continue to " + cue
		}
		fmt.Fprintf(&b, " %.1f–%.1fs %s.", max(a-start, 0), min(z, end)-start, cue)
		if b.Len() > 800 {
			break
		}
	}
	if b.Len() == 0 {
		return ""
	}
	return "Visible movement cues in local time, relative to screen directions. Follow the reference through each movement and release, including while silent. Do not read cues aloud." + b.String()
}

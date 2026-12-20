package agent

import (
	"context"
	"encoding/base64"
	"fmt"
	"slices"
	"strings"

	"creator-backend/internal/rustai"
)

// A generated frame is a private, transient execution input. It must never
// become a user-addressable role or enter a persisted prompt/step payload.
type videoContinuationKey struct{}

// Established by the validated workflow, never by an arbitrary tool argument.
type videoDirectorKey struct{}

func WithVideoDirector(ctx context.Context) context.Context {
	return context.WithValue(ctx, videoDirectorKey{}, true)
}

func videoDirector(ctx context.Context) bool {
	return ctx.Value(videoDirectorKey{}) == true
}

func WithVideoContinuation(ctx context.Context, jpeg []byte) context.Context {
	return context.WithValue(ctx, videoContinuationKey{}, jpeg)
}

func CheckVideoContinuation(model string, images int, catalog []rustai.ModelInfo) error {
	for _, m := range catalog {
		if m.Modality == "video" && (m.Code == model || m.ID == model) && model != "" && !m.MaxRefsUnknown && m.MaxReferenceVideos >= 1 && images >= 2 && images < min(m.MaxRefs, MaxVideoSources) {
			return nil
		}
	}
	return errVideoSourceLimit
}

// CheckRawVideoContinuation validates that a raw direct-edit V2V route has a
// spare reference-image slot for an injected tail-frame continuity anchor
// (even when the user provided zero or one replacement image).
func CheckRawVideoContinuation(model string, images int, catalog []rustai.ModelInfo) error {
	for _, m := range catalog {
		if m.Modality == "video" && (m.Code == model || m.ID == model) && model != "" && !m.MaxRefsUnknown && m.MaxReferenceVideos >= 1 && images >= 0 && images < min(m.MaxRefs, MaxVideoSources) {
			return nil
		}
	}
	return errVideoSourceLimit
}

func rawContinuationPrompt(prompt, model string, imageIndex int) string {
	tag := fmt.Sprintf("@Image %d", imageIndex)
	if strings.Contains(strings.ToLower(model), "minimax") {
		tag = fmt.Sprintf("reference image %d", imageIndex)
	}
	note := fmt.Sprintf("Visual continuity anchor: %s is the exact final frame of the immediately preceding edited segment. Match the subject's appearance, wardrobe, lighting, color tone, and background from %s at the start of this clip for a seamless continuation without any jump or style shift.", tag, tag)
	prompt = strings.TrimSpace(prompt)
	if prompt == "" {
		return note
	}
	return prompt + "\n" + note
}

func addVideoContinuation(ctx context.Context, model string, catalog []rustai.ModelInfo, roles videoSources, refs []resolvedRef, raw bool) (videoSources, []resolvedRef, int, error) {
	jpeg, requested := ctx.Value(videoContinuationKey{}).([]byte)
	if !requested {
		return roles, refs, 0, nil
	}
	if len(jpeg) < 4 || jpeg[0] != 0xff || jpeg[1] != 0xd8 {
		return nil, nil, 0, ErrVideoSourceOrder
	}
	if raw && len(roles) == 0 {
		if err := CheckRawVideoContinuation(model, len(refs), catalog); err != nil {
			return nil, nil, 0, err
		}
		refs = append(refs, resolvedRef{URL: "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(jpeg)})
		return roles, refs, len(refs), nil
	}
	if len(roles) != len(refs) || !(slices.Contains(roles, "look") || slices.Contains(roles, "continuity")) {
		return nil, nil, 0, ErrVideoSourceOrder
	}
	if err := CheckVideoContinuation(model, len(roles), catalog); err != nil {
		return nil, nil, 0, err
	}
	return append(roles, "continuation"), append(refs, resolvedRef{URL: "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(jpeg)}), 0, nil
}

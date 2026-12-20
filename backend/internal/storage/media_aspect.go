package storage

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"golang.org/x/image/draw"
)

// ToolAspect resolves the original separately for every fan-out item.
func ToolAspect(choice string, source image.Point) (image.Point, error) {
	switch choice {
	case "", "original":
		return source, nil
	case "1:1", "3:4", "4:3", "9:16", "16:9", "4:5", "5:4", "2:3", "3:2":
		var p image.Point
		fmt.Sscanf(choice, "%d:%d", &p.X, &p.Y)
		return p, nil
	}
	return image.Point{}, errors.New("不支持的输出比例")
}

func frameSize(long int, ratio image.Point) image.Point {
	scale := float64(long) / float64(max(1, ratio.X, ratio.Y))
	return image.Pt(max(1, int(math.Round(scale*float64(ratio.X)))), max(1, int(math.Round(scale*float64(ratio.Y)))))
}
func contain(src, frame image.Point, padding int) image.Rectangle {
	scale := min(float64(frame.X)/float64(src.X), float64(frame.Y)/float64(src.Y)) * float64(100-padding*2) / 100
	size := image.Pt(max(1, int(math.Round(scale*float64(src.X)))), max(1, int(math.Round(scale*float64(src.Y)))))
	start := frame.Sub(size).Div(2)
	return image.Rectangle{Min: start, Max: start.Add(size)}
}
func fitToolImage(img image.Image, ratio image.Point, bg color.Color) image.Image {
	source := img.Bounds()
	size := frameSize(max(source.Dx(), source.Dy()), ratio)
	if size == source.Size() {
		return img
	}
	canvas := image.NewNRGBA(image.Rectangle{Max: size})
	draw.Draw(canvas, canvas.Bounds(), image.NewUniform(bg), image.Point{}, draw.Src)
	draw.CatmullRom.Scale(canvas, contain(source.Size(), size, 0), img, source, draw.Over, nil)
	return canvas
}

// Read display dimensions, accounting for portrait phone clips and sample aspect.
func videoFrame(ctx context.Context, path string) (image.Point, error) {
	var probe struct {
		Streams []struct {
			Width, Height int
			SAR           string                   `json:"sample_aspect_ratio"`
			Side          []struct{ Rotation int } `json:"side_data_list"`
		}
	}
	b, err := exec.CommandContext(ctx, "ffprobe", "-v", "error", "-protocol_whitelist", "file", "-select_streams", "v:0", "-show_entries", "stream=width,height,sample_aspect_ratio:stream_side_data=rotation", "-of", "json", path).Output()
	if err != nil || json.Unmarshal(b, &probe) != nil || len(probe.Streams) == 0 {
		return image.Point{}, errors.New("无法读取视频画幅，请检查视频或 FFprobe")
	}
	v := probe.Streams[0]
	var x, y int
	if _, err := fmt.Sscanf(v.SAR, "%d:%d", &x, &y); err == nil && x > 0 && y > 0 {
		v.Width = int(math.Round(float64(v.Width) * float64(x) / float64(y)))
	}
	if len(v.Side) > 0 && v.Side[0].Rotation%180 != 0 {
		v.Width, v.Height = v.Height, v.Width
	}
	if min(v.Width, v.Height) < 1 || max(v.Width, v.Height) > 16384 {
		return image.Point{}, errors.New("视频尺寸无效")
	}
	return image.Pt(v.Width, v.Height), nil
}

func VideoAspect(ctx context.Context, choice string, source []byte) (image.Point, error) {
	if choice != "original" {
		return ToolAspect(choice, image.Point{})
	}
	file, err := os.CreateTemp("", "creator-input-*.mp4")
	if err != nil {
		return image.Point{}, err
	}
	defer os.Remove(file.Name())
	_, err = file.Write(source)
	file.Close()
	if err != nil {
		return image.Point{}, err
	}
	return videoFrame(ctx, file.Name())
}

// Preserve the original stream if the provider already returned the requested frame.
func (s *Service) FitToolVideo(ctx context.Context, sf *StoredFile, ratio image.Point) (*StoredFile, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	srcPath := sf.DiskPath
	if srcPath == "" {
		var err error
		srcPath, _, err = s.EnsureLocalMedia(ctx, sf.URL)
		if err != nil {
			return nil, err
		}
	}
	src, err := videoFrame(ctx, srcPath)
	if err != nil {
		return nil, err
	}
	size := frameSize(max(src.X, src.Y), ratio)
	if size == src {
		return sf, nil
	}
	size.X += (size.X % 2)
	size.Y += (size.Y % 2)
	dest := contain(src, size, 0)
	w, h := max(2, dest.Dx()/2*2), max(2, dest.Dy()/2*2)
	filter := fmt.Sprintf("scale=%d:%d,setsar=1,pad=%d:%d:(ow-iw)/2:(oh-ih)/2", w, h, size.X, size.Y)
	dir, err := os.MkdirTemp("", "creator-fit-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "result.mp4")
	err = exec.CommandContext(ctx, "ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file", "-i", srcPath, "-map", "0:v:0", "-map", "0:a?", "-vf", filter, "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-c:a", "copy", "-movflags", "+faststart", path).Run()
	if err != nil {
		return nil, errors.New("视频画幅调整失败")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	return s.SaveBytes(data, "mp4", "video/mp4", "result.mp4", "generated")
}

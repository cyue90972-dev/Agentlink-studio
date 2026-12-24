"""Generate the AgentLink Studio desktop icon (256px) from the same chain-link motif as icon.svg."""
from PIL import Image, ImageDraw
from pathlib import Path

SIZE = 512
OUT = Path(__file__).resolve().parent.parent / "studio" / "assets" / "icon.png"
OUT.parent.mkdir(parents=True, exist_ok=True)


def gradient_tile(size):
    top = (247, 250, 255)
    bottom = (225, 234, 255)
    img = Image.new("RGB", (size, size))
    px = img.load()
    for y in range(size):
        t = y / max(1, size - 1)
        color = tuple(round(top[i] * (1 - t) + bottom[i] * t) for i in range(3))
        for x in range(size):
            px[x, y] = color
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size - 1, size - 1), radius=120, fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(img, (0, 0), mask)
    return out


def ring(size, box, radius, angle, color, width):
    layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    draw.rounded_rectangle(box, radius=radius, outline=color, width=width)
    layer = layer.rotate(angle, center=((box[0] + box[2]) / 2, (box[1] + box[3]) / 2), resample=Image.Resampling.BICUBIC)
    return layer


def main():
    img = gradient_tile(SIZE)
    # Coordinates mirror icon.svg (36x36) scaled to 512.
    scale = SIZE / 36
    width = round(3 * scale)
    ring_a = ring(SIZE, (round(5 * scale), round(13.75 * scale), round(21 * scale), round(24.25 * scale)), round(5.25 * scale), 32, (61, 86, 230, 255), width)
    ring_b = ring(SIZE, (round(15 * scale), round(11.75 * scale), round(31 * scale), round(22.25 * scale)), round(5.25 * scale), 32, (20, 153, 131, 255), width)
    img.alpha_composite(ring_a)
    img.alpha_composite(ring_b)
    d = ImageDraw.Draw(img)
    r = round(1.5 * scale)
    cx = SIZE // 2
    d.ellipse((cx - r, cx - r, cx + r, cx + r), fill=(61, 86, 230, 255))
    img = img.resize((256, 256), Image.Resampling.LANCZOS)
    img.save(OUT, "PNG")
    ico = OUT.with_suffix(".ico")
    img.save(ico, format="ICO", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    print(f"wrote {OUT} ({OUT.stat().st_size} bytes)")


if __name__ == "__main__":
    main()

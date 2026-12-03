"""Generate BreakBuddy icons: app icon (png/ico) and tray icons. Requires Pillow."""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
GREEN = (46, 160, 67, 255)
WHITE = (255, 255, 255, 255)
BLACK = (0, 0, 0, 255)
SS = 4  # supersampling


def glyph(d, s, color, ox=0, oy=0, scale=1.0):
    """Standing desk with an up-chevron, drawn in a unit box of size s."""
    u = s * scale / 100.0
    def R(x0, y0, x1, y1):
        d.rounded_rectangle([ox + x0 * u, oy + y0 * u, ox + x1 * u, oy + y1 * u], radius=3 * u, fill=color)
    # chevron
    w = 9 * u
    d.line([(ox + 32 * u, oy + 36 * u), (ox + 50 * u, oy + 20 * u), (ox + 68 * u, oy + 36 * u)], fill=color, width=int(w), joint='curve')
    for cx, cy in ((32, 36), (50, 20), (68, 36)):
        d.ellipse([ox + cx * u - w / 2, oy + cy * u - w / 2, ox + cx * u + w / 2, oy + cy * u + w / 2], fill=color)
    # desk top
    R(18, 50, 82, 60)
    # legs
    R(26, 58, 35, 84)
    R(65, 58, 74, 84)


def app_icon(size):
    s = size * SS
    img = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    pad = s * 0.06
    d.rounded_rectangle([pad, pad, s - pad, s - pad], radius=s * 0.22, fill=GREEN)
    glyph(d, s, WHITE, ox=s * 0.12, oy=s * 0.1, scale=0.76)
    return img.resize((size, size), Image.LANCZOS)


def tray_color(size):
    s = size * SS
    img = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.ellipse([0, 0, s - 1, s - 1], fill=GREEN)
    glyph(d, s, WHITE, ox=s * 0.14, oy=s * 0.1, scale=0.72)
    return img.resize((size, size), Image.LANCZOS)


def tray_template(size):
    s = size * SS
    img = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    glyph(d, s, BLACK, ox=0, oy=-s * 0.02, scale=1.0)
    return img.resize((size, size), Image.LANCZOS)


def main():
    (ROOT / 'build').mkdir(exist_ok=True)
    (ROOT / 'assets').mkdir(exist_ok=True)
    big = app_icon(1024)
    big.save(ROOT / 'build' / 'icon.png')
    app_icon(256).save(ROOT / 'build' / 'icon.ico', sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    app_icon(256).save(ROOT / 'assets' / 'icon.png')
    tray_color(16).save(ROOT / 'assets' / 'tray.png')
    tray_color(32).save(ROOT / 'assets' / 'tray@2x.png')
    tray_template(16).save(ROOT / 'assets' / 'trayTemplate.png')
    tray_template(32).save(ROOT / 'assets' / 'trayTemplate@2x.png')
    print('icons written')


if __name__ == '__main__':
    main()

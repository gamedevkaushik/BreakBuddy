"""Generate BreakBuddy icons: app icon (png/ico) and tray icons. Requires Pillow."""
import math
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
GREEN = (46, 160, 67, 255)
WHITE = (255, 255, 255, 255)
BLACK = (0, 0, 0, 255)
CLEAR = (0, 0, 0, 0)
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


class Sign:
    """Draws in a box of 100 x 100 units at (ox, oy), size pixels wide."""

    def __init__(self, d, ox, oy, size, color, under):
        self.d, self.ox, self.oy, self.u, self.color, self.under = d, ox, oy, size / 100.0, color, under

    def _box(self, x0, y0, x1, y1):
        return [self.ox + x0 * self.u, self.oy + y0 * self.u, self.ox + x1 * self.u, self.oy + y1 * self.u]

    def rect(self, x0, y0, x1, y1, radius=5):
        self.d.rounded_rectangle(self._box(x0, y0, x1, y1), radius=radius * self.u, fill=self.color)

    def oval(self, x0, y0, x1, y1, hole=False):
        self.d.ellipse(self._box(x0, y0, x1, y1), fill=self.under if hole else self.color)

    def stroke(self, width, *points):
        self.d.line([(self.ox + x * self.u, self.oy + y * self.u) for x, y in points], fill=self.color, width=int(width * self.u), joint='curve')
        for x, y in points:
            self.oval(x - width / 2, y - width / 2, x + width / 2, y + width / 2)


def pause_sign(p):
    p.rect(20, 14, 42, 86)
    p.rect(58, 14, 80, 86)


def handset(p):
    """A telephone handset. Not a camera or a microphone: that would look as if BreakBuddy were recording."""
    p.stroke(17, *((88 - 66 * math.cos(math.radians(a)), 12 + 66 * math.sin(math.radians(a))) for a in [i * 7.5 for i in range(13)]))
    p.stroke(27, (25, 17), (27, 31))
    p.stroke(27, (71, 75), (85, 77))


def cup(p):
    p.oval(54, 32, 96, 72)
    p.oval(64, 42, 86, 62, hole=True)
    p.rect(8, 24, 74, 84, radius=16)
    p.rect(8, 24, 74, 50, radius=4)


# What the tray shows instead of the desk (Scheduler.trayState()): the sign, and the colour behind it on Windows and Linux.
STATES = {
    'Paused': (pause_sign, (110, 118, 129, 255)),
    'Call': (handset, (31, 111, 235, 255)),
    'Break': (cup, (191, 120, 10, 255)),
}


def tray_state(size, sign, color):
    """color None: a black template image for the macOS menu bar."""
    s = size * SS
    img = Image.new('RGBA', (s, s), CLEAR)
    d = ImageDraw.Draw(img)
    if color:
        d.ellipse([0, 0, s - 1, s - 1], fill=color)
    k = 0.58 if color else 0.8
    sign(Sign(d, s * (1 - k) / 2, s * (1 - k) / 2, s * k, WHITE if color else BLACK, color or CLEAR))
    return img.resize((size, size), Image.LANCZOS)


def tray_states():
    for name, (sign, color) in STATES.items():
        for size, suffix in ((16, ''), (32, '@2x')):
            tray_state(size, sign, color).save(ROOT / 'assets' / f'tray{name}{suffix}.png')
            tray_state(size, sign, None).save(ROOT / 'assets' / f'tray{name}Template{suffix}.png')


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
    tray_states()
    print('icons written')


if __name__ == '__main__':
    main()

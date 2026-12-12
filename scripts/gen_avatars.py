#!/usr/bin/env python3
"""Génère les avatars de webhook (512×512 PNG) : fond dégradé arrondi + icône blanche.

Style : carré arrondi, dégradé vertical par catégorie, surlignage lumineux en
haut-gauche, icône « line icon » blanche (traits ronds), ombre douce du glyphe.
Chaque système de notification (experiments, strings, routes, actus…) possède
sa propre teinte et son propre glyphe : les 36 identités de
src/lib/webhook_identity.js ont toutes un fichier dédié.

Sortie : assets/webhook-avatars/<key>.png + preview.png (planche 6 colonnes).

Usage : python3 scripts/gen_avatars.py   (requiert cairosvg + Pillow)
"""
import colorsys
import io
import math
import os

import cairosvg

OUT = os.path.join(os.path.dirname(__file__), "..", "assets", "webhook-avatars")
S = 512
STROKE = 26

# ---------------------------------------------------------------- palette ----
def grad(h, s=0.72, l1=0.60, l2=0.36):
    """Couleurs de dégradé (haut → bas) pour une teinte donnée."""
    r1, g1, b1 = [int(c * 255) for c in colorsys.hls_to_rgb(h / 360, l1, s)]
    r2, g2, b2 = [int(c * 255) for c in colorsys.hls_to_rgb(h / 360, l2, s)]
    return f"#{r1:02X}{g1:02X}{b1:02X}", f"#{r2:02X}{g2:02X}{b2:02X}"

# hue par identité (écartées sur la roue pour rester lisibles et distinctes)
HUES = {
    "experiments": 262, "strings": 236, "routes": 199, "dismissible": 172,
    "apex": 215, "userRollouts": 293, "gistRollouts": 152, "blog": 28,
    "alerts": 4, "newsMonde": 217,
    "newsEurope": 226, "newsAmeriques": 128, "newsAsie": 24,
    "newsAfrique": 44, "newsMoyenorient": 282,
    "newsSocial": 330, "newsFoot": 112, "newsTech": 190,
    "newsSpotify": 140, "newsGaming": 248, "newsCinema": 38,
    "newsF1": 356, "newsBasket": 20, "newsScience": 275,
    "newsCrypto": 48, "newsRap": 258, "newsIa": 203,
    "newsAnime": 308, "newsTennis": 84, "newsMma": 344,
    "newsAuto": 206, "discordStatus": 160, "phoenix": 16,
    "mobile": 210, "quests": 188, "shop": 100,
}

# --------------------------------------------------------------- helpers ----
def ic(children, sw=STROKE):
    body = "\n".join(children)
    return (f'<g fill="none" stroke="#FFFFFF" stroke-width="{sw}" '
            f'stroke-linecap="round" stroke-linejoin="round">{body}</g>')

def line(x1, y1, x2, y2, sw=STROKE):
    return f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke-width="{sw}"/>'

def circ(cx, cy, r, sw=STROKE):
    return f'<circle cx="{cx}" cy="{cy}" r="{r}" stroke-width="{sw}"/>'

def dot(cx, cy, r):
    return f'<circle cx="{cx}" cy="{cy}" r="{r}" fill="#FFFFFF" stroke="none"/>'

def rrect(x, y, w, h, r, sw=STROKE):
    return (f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" '
            f'stroke-width="{sw}"/>')

def path(d, sw=STROKE):
    return f'<path d="{d}" stroke-width="{sw}"/>'

def poly(pts, close=True, sw=STROKE):
    tag = "polygon" if close else "polyline"
    p = " ".join(f"{x},{y}" for x, y in pts)
    return f'<{tag} points="{p}" stroke-width="{sw}"/>'

# ------------------------------------------------------------ les icônes ----
def globe(cx, cy, r, region=None):
    """Globe : cercle + équateur + méridiens ; region = (dx,dy) point rempli."""
    parts = [
        circ(cx, cy, r),
        f'<ellipse cx="{cx}" cy="{cy}" rx="{r * 0.45:.0f}" ry="{r:.0f}"/>',
        line(cx - r, cy, cx + r, cy),
        f'<path d="M {cx - r * 0.82:.0f} {cy - r * 0.55:.0f} Q {cx} {cy - r * 0.18:.0f} {cx + r * 0.82:.0f} {cy - r * 0.55:.0f}" stroke-width="{STROKE - 6}"/>',
        f'<path d="M {cx - r * 0.82:.0f} {cy + r * 0.55:.0f} Q {cx} {cy + r * 0.18:.0f} {cx + r * 0.82:.0f} {cy + r * 0.55:.0f}" stroke-width="{STROKE - 6}"/>',
    ]
    if region:
        dx, dy = region
        parts.append(dot(cx + dx, cy + dy, 34))
    return ic(parts)

ICONS = {
    "experiments": ic([
        path("M 226 132 L 226 238 L 156 356 Q 140 384 172 384 L 340 384 Q 372 384 356 356 L 286 238 L 286 132"),
        line(206, 132, 306, 132),
        line(186, 292, 326, 292),
        dot(244, 340, 18), dot(290, 322, 12),
    ]),
    "strings": ic([
        line(146, 176, 366, 176),
        line(146, 244, 366, 244),
        line(146, 312, 306, 312),
        line(146, 380, 226, 380),
    ]),
    "routes": ic([
        circ(180, 176, 40), circ(330, 336, 40),
        path("M 180 216 L 180 268 Q 180 336 250 336 L 288 336"),
        dot(180, 336, 26),
        line(220, 176, 330, 176),
        path("M 330 176 L 330 294"),
    ]),
    "dismissible": ic([
        rrect(146, 150, 176, 150, 26),
        line(186, 216, 282, 216, STROKE - 6),
        line(186, 256, 250, 256, STROKE - 6),
        circ(324, 340, 66),
        line(300, 316, 348, 364),
        line(348, 316, 300, 364),
    ]),
    "apex": ic([
        rrect(146, 140, 220, 92, 22),
        rrect(146, 288, 220, 92, 22),
        dot(190, 186, 14), dot(190, 334, 14),
        line(250, 186, 326, 186, STROKE - 8),
        line(250, 334, 326, 334, STROKE - 8),
    ]),
    "userRollouts": ic([
        circ(196, 196, 56),
        path("M 116 372 Q 116 292 196 292 Q 276 292 276 372"),
        path("M 288 176 Q 330 186 330 236 Q 330 286 288 296"),
        path("M 300 320 Q 396 326 396 372"),
    ]),
    "gistRollouts": ic([
        poly([(172, 156), (110, 256), (172, 356)], close=False),
        poly([(340, 156), (402, 256), (340, 356)], close=False),
        line(296, 136, 216, 376),
    ]),
    "blog": ic([
        rrect(126, 156, 260, 200, 22),
        path("M 386 216 L 386 316 Q 386 356 346 356 L 126 356"),
        rrect(160, 190, 90, 70, 12, STROKE - 8),
        line(280, 200, 352, 200, STROKE - 8),
        line(280, 232, 352, 232, STROKE - 8),
        line(160, 300, 352, 300, STROKE - 8),
    ]),
    "alerts": ic([
        poly([(256, 128), (404, 380), (108, 380)]),
        line(256, 220, 256, 296),
        dot(256, 334, 15),
    ]),
    "newsMonde": globe(256, 256, 128),
    "newsEurope": globe(256, 256, 128, region=(-38, -34)),
    "newsAmeriques": globe(256, 256, 128, region=(-58, 8)),
    "newsAsie": globe(256, 256, 128, region=(62, -30)),
    "newsAfrique": globe(256, 256, 128, region=(4, 48)),
    "newsMoyenorient": globe(256, 256, 128, region=(34, 18)),
    "newsSocial": ic([
        rrect(112, 148, 200, 148, 34),
        path("M 168 296 L 168 344 L 216 296"),
        path("M 340 208 Q 404 214 404 288 Q 404 342 348 348 L 348 392 L 300 348"),
        dot(164, 222, 12), dot(212, 222, 12), dot(260, 222, 12),
    ]),
    "newsFoot": ic([
        circ(256, 256, 126),
        poly([(256, 208), (300, 240), (284, 292), (228, 292), (212, 240)]),
        line(256, 208, 256, 130),
        line(300, 240, 374, 218),
        line(284, 292, 330, 352),
        line(228, 292, 182, 352),
        line(212, 240, 138, 218),
    ]),
    "newsTech": ic([
        rrect(176, 116, 160, 280, 34),
        line(176, 356, 336, 356, STROKE - 10),
        line(232, 152, 280, 152, STROKE - 12),
    ]),
    "newsSpotify": ic([
        circ(256, 256, 126),
        path("M 176 220 Q 260 196 336 226", STROKE - 6),
        path("M 186 274 Q 262 254 326 280", STROKE - 6),
        path("M 196 322 Q 262 306 318 328", STROKE - 6),
    ]),
    "newsGaming": ic([
        path("M 130 196 Q 256 156 382 196 Q 424 210 420 268 Q 416 340 376 344 Q 344 346 322 312 L 300 288 Q 256 276 212 288 L 190 312 Q 168 346 136 344 Q 96 340 92 268 Q 88 210 130 196"),
        line(160, 232, 160, 280),
        line(136, 256, 184, 256),
        dot(356, 244, 16), dot(326, 276, 16),
    ]),
    "newsCinema": ic([
        rrect(126, 196, 260, 160, 20),
        poly([(126, 196), (126, 148), (386, 148), (386, 196)]),
        line(170, 148, 200, 196, STROKE - 8),
        line(244, 148, 274, 196, STROKE - 8),
        line(318, 148, 348, 196, STROKE - 8),
        dot(256, 276, 40),
    ]),
    "newsF1": ic([
        circ(256, 256, 126),
        line(256, 256, 336, 190),
        dot(256, 256, 24),
        line(256, 130, 256, 152, STROKE - 8),
        line(382, 256, 360, 256, STROKE - 8),
        line(166, 180, 182, 194, STROKE - 8),
    ]),
    "newsBasket": ic([
        circ(256, 256, 126),
        line(130, 256, 382, 256),
        path("M 256 130 L 256 382"),
        path("M 156 168 Q 262 256 156 344", STROKE - 8),
        path("M 356 168 Q 250 256 356 344", STROKE - 8),
    ]),
    "newsScience": ic([
        f'<ellipse cx="256" cy="256" rx="128" ry="52" stroke-width="{STROKE - 8}"/>',
        f'<ellipse cx="256" cy="256" rx="128" ry="52" transform="rotate(60 256 256)" stroke-width="{STROKE - 8}"/>',
        f'<ellipse cx="256" cy="256" rx="128" ry="52" transform="rotate(120 256 256)" stroke-width="{STROKE - 8}"/>',
        dot(256, 256, 26),
    ]),
    "newsCrypto": ic([
        circ(256, 256, 126),
        path("M 226 196 L 226 316 M 226 196 L 286 196 Q 320 196 320 228 Q 320 256 286 256 L 226 256 M 286 256 Q 326 256 326 286 Q 326 316 286 316 L 226 316", STROKE - 6),
        line(246, 172, 246, 196, STROKE - 6),
        line(286, 172, 286, 196, STROKE - 6),
        line(246, 316, 246, 340, STROKE - 6),
        line(286, 316, 286, 340, STROKE - 6),
    ]),
    "newsRap": ic([
        rrect(226, 118, 60, 150, 30),
        path("M 166 246 Q 166 340 256 340 Q 346 340 346 246"),
        line(256, 340, 256, 392),
        line(196, 392, 316, 392),
    ]),
    "newsIa": ic([
        rrect(166, 166, 180, 180, 30),
        rrect(214, 214, 84, 84, 16, STROKE - 8),
        line(216, 166, 216, 126, STROKE - 8),
        line(296, 166, 296, 126, STROKE - 8),
        line(216, 386, 216, 346, STROKE - 8),
        line(296, 386, 296, 346, STROKE - 8),
        line(166, 216, 126, 216, STROKE - 8),
        line(166, 296, 126, 296, STROKE - 8),
        line(386, 216, 346, 216, STROKE - 8),
        line(386, 296, 346, 296, STROKE - 8),
    ]),
    "newsAnime": ic([
        path("M 146 156 L 366 156 Q 396 156 396 186 L 396 296 Q 396 326 366 326 L 236 326 L 166 386 L 176 326 Q 146 326 146 296 L 146 186 Q 146 156 176 156 Z"),
        path("M 262 200 L 272 228 L 300 238 L 272 248 L 262 276 L 252 248 L 224 238 L 252 228 Z", STROKE - 10),
    ]),
    "newsTennis": ic([
        '<ellipse cx="212" cy="212" rx="82" ry="104" transform="rotate(30 212 212)"/>',
        f'<path d="M 158 156 Q 212 190 292 222" stroke-width="{STROKE - 10}" transform="rotate(-8 212 212)"/>',
        f'<path d="M 132 244 Q 190 262 250 302" stroke-width="{STROKE - 10}" transform="rotate(-8 212 212)"/>',
        line(296, 302, 366, 372),
        dot(148, 368, 30),
    ]),
    "newsMma": ic([
        path("M 156 200 Q 156 150 216 150 L 306 150 Q 376 150 376 240 Q 376 300 340 330 Q 310 356 260 356 L 216 356 Q 156 356 156 296 Z"),
        path("M 156 240 Q 116 240 116 280 Q 116 320 156 316"),
        line(200, 356, 200, 396, STROKE - 8),
        line(320, 356, 320, 396, STROKE - 8),
        line(200, 396, 320, 396, STROKE - 8),
    ]),
    "newsAuto": ic([
        path("M 108 330 L 108 288 Q 108 264 132 260 L 162 208 Q 172 190 196 190 L 316 190 Q 340 190 350 208 L 380 260 Q 404 264 404 288 L 404 330 Q 404 344 390 344 L 360 344"),
        line(152, 344, 316, 344),
        line(108, 330, 122, 344, STROKE - 6),
        circ(136, 344, 26, STROKE - 8),
        circ(346, 344, 26, STROKE - 8),
        line(150, 258, 362, 258, STROKE - 8),
    ]),
    "discordStatus": ic([
        rrect(126, 146, 260, 220, 26),
        poly([(150, 276), (216, 276), (244, 210), (276, 322), (302, 256), (362, 256)], close=False),
    ]),
    "phoenix": ic([
        path("M 256 116 Q 300 172 284 228 Q 330 206 344 156 Q 398 220 380 288 Q 362 356 288 380 Q 316 336 292 306 Q 272 282 264 250 Q 224 288 236 340 Q 178 314 164 254 Q 152 200 200 152 Q 214 200 248 220 Q 234 168 256 116"),
        path("M 196 386 Q 256 412 316 386", STROKE - 8),
    ]),
    "mobile": ic([
        rrect(186, 106, 140, 260, 30),
        line(186, 326, 326, 326, STROKE - 10),
        path("M 256 380 L 256 300 M 226 350 L 256 380 L 286 350", STROKE - 4),
        line(236, 142, 276, 142, STROKE - 12),
    ]),
    "quests": ic([
        poly([(196, 148), (316, 148), (396, 240), (256, 396), (116, 240)]),
        line(116, 240, 396, 240, STROKE - 8),
        line(196, 148, 230, 240, STROKE - 8),
        line(316, 148, 282, 240, STROKE - 8),
        line(230, 240, 256, 396, STROKE - 8),
    ]),
    "shop": ic([
        path("M 146 216 L 366 216 L 386 392 L 126 392 Z"),
        path("M 196 216 L 196 176 Q 196 120 256 120 Q 316 120 316 176 L 316 216"),
    ]),
}

# ------------------------------------------------------------- rendering ----
def avatar_svg(key):
    c1, c2 = grad(HUES[key])
    icon = ICONS[key]
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="{S}" height="{S}" viewBox="0 0 {S} {S}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.4" y2="1">
      <stop offset="0" stop-color="{c1}"/>
      <stop offset="1" stop-color="{c2}"/>
    </linearGradient>
    <radialGradient id="hl" cx="0.28" cy="0.20" r="0.9">
      <stop offset="0" stop-color="#FFFFFF" stop-opacity="0.22"/>
      <stop offset="0.55" stop-color="#FFFFFF" stop-opacity="0"/>
    </radialGradient>
    <filter id="sh" x="-20%" y="-20%" width="140%" height="140%">
      <feDropShadow dx="0" dy="7" stdDeviation="9" flood-color="#000000" flood-opacity="0.28"/>
    </filter>
  </defs>
  <rect width="{S}" height="{S}" rx="112" fill="url(#bg)"/>
  <rect width="{S}" height="{S}" rx="112" fill="url(#hl)"/>
  <rect x="6" y="6" width="{S - 12}" height="{S - 12}" rx="106" fill="none"
        stroke="#FFFFFF" stroke-opacity="0.22" stroke-width="4"/>
  <g filter="url(#sh)">{icon}</g>
</svg>'''

def render(key):
    png = cairosvg.svg2png(bytestring=avatar_svg(key).encode(), output_width=S, output_height=S)
    with open(os.path.join(OUT, f"{key}.png"), "wb") as f:
        f.write(png)
    return png

def main():
    os.makedirs(OUT, exist_ok=True)
    keys = sorted(ICONS)
    assert len(keys) == 36, f"attendu 36 icônes, trouvé {len(keys)}"
    for k in keys:
        render(k)
        print("ok", k)

    # Planche de prévisualisation 6 colonnes
    from PIL import Image
    cols, cell, pad = 6, 132, 14
    rows = math.ceil(len(keys) / cols)
    W = cols * cell + (cols + 1) * pad
    Hh = rows * cell + (rows + 1) * pad
    board = Image.new("RGB", (W, Hh), (30, 31, 34))
    for i, k in enumerate(keys):
        im = Image.open(io.BytesIO(render(k))).resize((cell, cell), Image.LANCZOS)
        board.paste(im, (pad + (i % cols) * (cell + pad), pad + (i // cols) * (cell + pad)))
    board.save(os.path.join(OUT, "preview.png"))
    print("preview ->", os.path.join(OUT, "preview.png"))

if __name__ == "__main__":
    main()

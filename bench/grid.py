import sys
from PIL import Image, ImageDraw, ImageFont
# usage: grid.py out.png cols tile "label=path" ...
out, cols, tile = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
items = [a.split("=", 1) for a in sys.argv[4:]]
rows = (len(items) + cols - 1) // cols
H = 44
g = Image.new("RGB", (cols * tile, rows * (tile + H)), "white")
try: f = ImageFont.truetype("/System/Library/Fonts/Helvetica.ttc", 26)
except Exception: f = ImageFont.load_default()
d = ImageDraw.Draw(g)
for i, (lab, p) in enumerate(items):
    x, y = (i % cols) * tile, (i // cols) * (tile + H)
    g.paste(Image.open(p).convert("RGB").resize((tile, tile), Image.LANCZOS), (x, y + H))
    d.text((x + 8, y + 8), lab, fill="black", font=f)
g.save(out)

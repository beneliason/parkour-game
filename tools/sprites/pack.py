"""Builds public/avatar.png from run.png and ../spritesheet.png.

    python3 tools/sprites/pack.py      (needs: pip install pillow numpy)

Every pose goes in a 160x176 cell, with the body centred on x=80 and the ground at the bottom
edge. The cell order is used by FRAMES in public/game.js.
"""
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

HERE = Path(__file__).parent
CELL_W, CELL_H, COLS = 160, 176, 4
OLD_SCALE = 0.5         # keeps the old poses the size they always were in the game
RUN_SCALE = 0.41        # the run art is drawn larger; this makes the heads match
BODY_BEHIND_HEAD = 20   # run art pixels from the middle of the head back to the middle of the body

# Poses in tools/spritesheet.png: box around the pose, x of the middle of the body, y of the ground
OLD = [
    ((836, 118, 1035, 400), 935.5, 400),    # jump: launch
    ((1056, 86, 1285, 400), 1157.5, 400),   # jump: top
    ((1283, 150, 1487, 400), 1385, 400),    # jump: falling
    ((88, 525, 258, 797), 173, 797),        # standing
]


def key_out_surround(im):
    """Makes the flat background transparent, working in from the edges so dark clothes are safe."""
    rgb = np.asarray(im.convert('RGB')).astype(int)
    near = np.abs(rgb - rgb[2, 2]).max(axis=2) < 22
    mask = Image.fromarray(np.pad(near, 1, constant_values=True).astype('uint8') * 255).copy()
    ImageDraw.floodfill(mask, (0, 0), 128)
    alpha = np.where(np.asarray(mask)[1:-1, 1:-1] == 128, 0, 255)
    return Image.fromarray(np.dstack([rgb, alpha]).astype('uint8'))


def key_out_magenta(im):
    """Makes the background transparent and takes the magenta tint out of edge pixels."""
    rgb = np.asarray(im.convert('RGB')).astype(float)
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    tint = np.clip(np.minimum(r, b) - g, 0, 255)
    edge = tint > 25
    out = np.dstack([np.where(edge, r - tint, r), g, np.where(edge, b - tint, b),
                     np.where(tint > 150, 0, 255)])
    return Image.fromarray(out.round().astype('uint8'))


def head_centre(im):
    """x of the middle of the hair: the steadiest part of the body, so the run does not wobble."""
    solid = np.asarray(im)[..., 3] > 0
    top = np.nonzero(solid.any(axis=1))[0][0]
    xs = np.nonzero(solid[top:top + 90].any(axis=0))[0]
    return (xs[0] + xs[-1]) / 2


def place(sheet, index, im, centre, ground, scale):
    """Draws im into a cell so that (centre, ground) in im lands on the bottom middle."""
    w, h = CELL_W / scale, CELL_H / scale
    pad = 400
    big = Image.new('RGBA', (im.width + 2 * pad, im.height + 2 * pad))
    big.paste(im, (pad, pad))
    box = (centre - w / 2, ground - h, centre + w / 2, ground)
    cell = big.resize((CELL_W, CELL_H), Image.Resampling.BOX, tuple(v + pad for v in box))
    alpha = np.asarray(cell)[..., 3]
    assert not (alpha[0].any() or alpha[:, 0].any() or alpha[:, -1].any()), f'pose {index} does not fit'
    sheet.paste(cell, (index % COLS * CELL_W, index // COLS * CELL_H))


def main():
    sheet = Image.new('RGBA', (COLS * CELL_W, 3 * CELL_H))
    run = key_out_magenta(Image.open(HERE / 'run.png'))
    w, h = run.width // 4, run.height // 2
    for row in range(2):
        cells = [run.crop((c * w, row * h, (c + 1) * w, (row + 1) * h)) for c in range(4)]
        ground = max(c.getchannel('A').getbbox()[3] for c in cells)
        for col, cell in enumerate(cells):
            place(sheet, row * 4 + col, cell, head_centre(cell) - BODY_BEHIND_HEAD, ground, RUN_SCALE)

    old = Image.open(HERE.parent / 'spritesheet.png')
    for i, (box, centre, ground) in enumerate(OLD):
        place(sheet, 8 + i, key_out_surround(old.crop(box)), centre - box[0], ground - box[1], OLD_SCALE)

    sheet.save(HERE.parent.parent / 'public' / 'avatar.png', optimize=True)


if __name__ == '__main__':
    main()

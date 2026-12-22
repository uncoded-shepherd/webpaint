"""Writes the image files next to this script with Pillow and libtiff, so the decoders
are tested on files another program made. test/patterns.ts holds the same patterns.

Run it with Python 3 and Pillow 12 only to add a file: python3 make.py
"""

from pathlib import Path

from PIL import Image, TiffImagePlugin

W, H = 37, 23
HERE = Path(__file__).parent
PALETTE = [(250, 10, 20), (0, 200, 40), (30, 60, 220), (255, 255, 255), (0, 0, 0)]


def picture(mode, pixel):
    image = Image.new(mode, (W, H))
    image.putdata([pixel(x, y) for y in range(H) for x in range(W)])
    return image


def colour(x, y):
    return ((x * 7 + y * 3) & 255, (x * 2 + y * 11) & 255, (255 - x * 5 - y) & 255)


def cell(x, y):
    return (x // 3 + y // 2) % 5


rgb = picture("RGB", colour)
rgba = picture("RGBA", lambda x, y: (*colour(x, y), (x * 7) & 255))
gray = picture("L", lambda x, y: (x * 6 + y * 2) & 255)
gray_alpha = picture("LA", lambda x, y: ((x * 6 + y * 2) & 255, (y * 11) & 255))
gray16 = picture("I;16", lambda x, y: ((x * 6 + y * 2) & 255) * 257)
bilevel = picture("1", lambda x, y: 0 if ((x >> 2) + (y >> 1)) % 3 == 0 else 255)
cmyk = picture("CMYK", lambda x, y: ((x * 6) & 255, (y * 9) & 255, 40, 20))
indexed = picture("P", cell)
indexed.putpalette([c for entry in PALETTE for c in entry])


def save(image, name, **options):
    image.save(HERE / name, **options)


save(rgb, "rgb.png")
save(rgba, "rgba.png")
save(gray, "gray.png")
save(gray_alpha, "gray-alpha.png")
save(gray16, "gray16.png")
save(bilevel, "bilevel.png")
save(indexed, "indexed4.png", bits=4)
save(indexed, "indexed8.png", bits=8)
save(indexed, "indexed-clear.png", transparency=bytes([0, 128, 255, 255, 255]))
save(rgb, "rgb-key.png", transparency=colour(4, 5))

save(rgb, "rgb.bmp")
save(gray, "gray.bmp")
save(indexed, "indexed.bmp")
save(bilevel, "bilevel.bmp")

square = Image.new("RGBA", (32, 32), (10, 200, 90, 255))
square.paste((0, 0, 0, 0), (0, 0, 8, 8))
save(square, "png.ico", sizes=[(16, 16), (32, 32)])
save(square, "dib.ico", sizes=[(16, 16), (32, 32)], bitmap_format="bmp")

strips = TiffImagePlugin.ImageFileDirectory_v2()
strips[278] = 5
differenced = TiffImagePlugin.ImageFileDirectory_v2()
differenced[317] = 2
save(rgb, "raw.tiff")
save(rgb, "lzw.tiff", compression="tiff_lzw", tiffinfo=strips)
save(rgb, "lzw-predictor.tiff", compression="tiff_lzw", tiffinfo=differenced)
save(rgba, "deflate-alpha.tiff", compression="tiff_adobe_deflate")
save(rgb, "packbits.tiff", compression="packbits")
save(gray, "gray.tiff", compression="tiff_lzw")
save(gray16, "gray16.tiff")
save(cmyk, "cmyk.tiff", compression="tiff_lzw")
save(bilevel, "bilevel.tiff")
save(bilevel, "fax-group3.tiff", compression="group3")
save(bilevel, "fax-group4.tiff", compression="group4")
save(bilevel, "fax-rle.tiff", compression="tiff_ccitt")
save(rgb, "jpeg.tiff", compression="jpeg")

save(rgb, "photo.jpg", quality=95, subsampling=0)
save(rgb, "progressive.jpg", quality=95, subsampling=0, progressive=True)
second = Image.new("P", (W, H), 0)
second.putpalette(indexed.getpalette())
save(indexed, "two-frames.gif", save_all=True, append_images=[second], duration=50)
save(rgb, "lossy.webp", quality=95)
save(rgb, "lossless.webp", lossless=True)
save(rgba, "alpha.webp", lossless=True, exact=True)

turned = Image.Exif()
turned[274] = 6  # Shown a quarter turn to the right.
save(rgb, "turned.jpg", quality=95, subsampling=0, exif=turned)
save(rgb, "photo.jp2", irreversible=False)

# locked.pdf (needs a password to open) and protected.pdf (opens, but may not be
# changed) are one page of 50 x 40 points, the left half red, encrypted with qpdf:
#   qpdf --static-id --encrypt open owner 256 -- plain.pdf locked.pdf
#   qpdf --static-id --encrypt "" owner 256 -- plain.pdf protected.pdf

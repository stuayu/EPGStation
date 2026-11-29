"""
モバイルアプリ (Capacitor) のアイコンを、Web UI のアイコン (client/public/icon/ios-large.png) から生成する。

Web ブラウザに表示しているアイコンとネイティブアプリのアイコンを揃えるための手順を残したもの。
元画像を差し替えたときだけ再実行する。

使い方 (リポジトリのルートで):
    uv run --with pillow python tools/mobile/generate-app-icons.py

生成物:
    - iOS: mobile/ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png (1024x1024、アルファ無し)
    - Android: mobile/android/app/src/main/res/mipmap-*/ic_launcher.png / ic_launcher_round.png (レガシー)
    - Android: 同 ic_launcher_foreground.png (アダプティブ。背景は values/ic_launcher_background.xml の白)
"""

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / 'client' / 'public' / 'icon' / 'ios-large.png'
IOS_ICON = ROOT / 'mobile' / 'ios' / 'App' / 'App' / 'Assets.xcassets' / 'AppIcon.appiconset' / 'AppIcon-512@2x.png'
ANDROID_RES = ROOT / 'mobile' / 'android' / 'app' / 'src' / 'main' / 'res'

# (密度, レガシーアイコン px, アダプティブ前景 px。前景は 108dp 四方)
ANDROID_DENSITIES = [
    ('mdpi', 48, 108),
    ('hdpi', 72, 162),
    ('xhdpi', 96, 216),
    ('xxhdpi', 144, 324),
    ('xxxhdpi', 192, 432),
]

# アダプティブアイコンはランチャーが外周を切り抜く (最も厳しい円形で、見える範囲は 108dp のうち中央 72dp)。
# 元画像のテレビ (台座を含む) の対角線が円に収まるように縮小する。0.81 だとテレビの四隅が円から欠けた
FOREGROUND_SCALE = 0.66

# 元画像の線・本体の色 (#424EB2)。この色の R 成分を「完全に不透明」の基準にして白を透過へ変換する
INK_RED = 0x42


def load_source() -> Image.Image:
    """
    元画像を RGBA で読み込む

    Returns:
        Image.Image: RGBA 画像
    """
    return Image.open(SOURCE).convert('RGBA')


def flatten_on_white(image: Image.Image) -> Image.Image:
    """
    白い背景へ合成してアルファを無くす (App Store 用アイコンはアルファ不可)

    Args:
        image (Image.Image): RGBA 画像

    Returns:
        Image.Image: RGB 画像
    """
    background = Image.new('RGB', image.size, (255, 255, 255))
    background.paste(image, mask=image.split()[3])

    return background


def white_to_transparent(image: Image.Image) -> Image.Image:
    """
    白地の画像を、白を透過にした前景へ変換する。縁の中間色は不透明度へ正しく変換する

    Args:
        image (Image.Image): RGBA 画像 (白地に単色の図形)

    Returns:
        Image.Image: 図形部分だけを残した RGBA 画像
    """
    rgb = flatten_on_white(image)
    red = rgb.split()[0]
    # R=255 (白) → 透明、R=INK_RED (図形の色) → 不透明
    alpha = red.point(lambda value: max(0, min(255, round((255 - value) * 255 / (255 - INK_RED)))))
    ink = Image.new('RGBA', image.size, (INK_RED, 0x4E, 0xB2, 0))
    ink.putalpha(alpha)

    return ink


def make_round(image: Image.Image) -> Image.Image:
    """
    円形に切り抜く (レガシーの丸アイコン用)

    Args:
        image (Image.Image): 正方形の RGBA 画像

    Returns:
        Image.Image: 円形の RGBA 画像
    """
    scale = 4
    mask = Image.new('L', (image.width * scale, image.height * scale), 0)
    ImageDraw.Draw(mask).ellipse((0, 0, mask.width - 1, mask.height - 1), fill=255)
    mask = mask.resize(image.size, Image.LANCZOS)
    result = image.copy()
    result.putalpha(mask)

    return result


def make_foreground(ink: Image.Image, size: int) -> Image.Image:
    """
    アダプティブ前景を作る。安全領域に収まるよう縮小して、透明な正方形の中央へ置く

    Args:
        ink (Image.Image): 白を透過にした図形
        size (int): 前景の一辺 (px)

    Returns:
        Image.Image: RGBA 画像
    """
    inner = round(size * FOREGROUND_SCALE)
    scaled = ink.resize((inner, inner), Image.LANCZOS)
    canvas = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    offset = (size - inner) // 2
    canvas.paste(scaled, (offset, offset), scaled)

    return canvas


def main() -> None:
    source = load_source()

    flatten_on_white(source).resize((1024, 1024), Image.LANCZOS).save(IOS_ICON, 'PNG')
    print(f'iOS: {IOS_ICON.relative_to(ROOT)}')

    legacy_source = flatten_on_white(source).convert('RGBA')
    ink = white_to_transparent(source)
    for density, legacy_px, foreground_px in ANDROID_DENSITIES:
        directory = ANDROID_RES / f'mipmap-{density}'
        legacy = legacy_source.resize((legacy_px, legacy_px), Image.LANCZOS)
        legacy.save(directory / 'ic_launcher.png', 'PNG')
        make_round(legacy).save(directory / 'ic_launcher_round.png', 'PNG')
        make_foreground(ink, foreground_px).save(directory / 'ic_launcher_foreground.png', 'PNG')
        print(f'Android {density}: legacy {legacy_px}px / foreground {foreground_px}px')


if __name__ == '__main__':
    main()

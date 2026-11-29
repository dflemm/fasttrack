# Draws the app icon (the board from above, Amish Maple colors) from the game page itself.
# Run after `node preview/build.mjs`, then run the build once more so the page embeds the new icons.
import asyncio, os
from playwright.async_api import async_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PAGE = 'file://' + os.path.join(ROOT, 'dist', 'index.html')
BG = '#24332b'
CSS = """header, #side, #turnbar, #camBtns, #over, #glow, dialog { display: none !important; }
main { padding: 0 !important; display: block !important; }
#boardwrap { position: fixed !important; inset: %s; margin: 0 !important; }
html, body { background: %s !important; }"""

async def shot(browser, size, path, inset='0', bg=BG, transparent=False):
    pg = await browser.new_page(viewport={'width': size, 'height': size})
    await pg.goto(PAGE); await pg.wait_for_timeout(400)
    await pg.evaluate("__ft.newGame(2)")
    await pg.add_style_tag(content=CSS % (inset, 'transparent' if transparent else bg))
    await pg.evaluate("__ft.flyTo({ tilt: 0, spin: 0, zoom: 1, px: 0, py: 0 })")
    await pg.wait_for_timeout(900)
    await pg.screenshot(path=path, omit_background=transparent)
    await pg.close()

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        for n in (64, 180, 192, 512):
            await shot(b, n, os.path.join(ROOT, 'icons', f'icon-{n}.png'))
        a = os.path.join(ROOT, 'app', 'assets')
        await shot(b, 1024, os.path.join(a, 'icon-only.png'))
        await shot(b, 1024, os.path.join(a, 'icon-foreground.png'), inset='19%', transparent=True)   # Android adaptive icon: art in the safe middle
        await shot(b, 1024, os.path.join(a, 'icon-background.png'), inset='200%')                      # plain background color
        await shot(b, 2732, os.path.join(a, 'splash.png'), inset='31%')
        await b.close()
asyncio.run(main())

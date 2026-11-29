# Drives the page through the main single-device flows and saves screenshots.
import sys, asyncio
from playwright.async_api import async_playwright
page_path, out = sys.argv[1], sys.argv[2]

async def take_turn(pg):
    if await pg.locator('#passDlg[open]').count(): await pg.click('#passOk'); await pg.wait_for_timeout(500)
    st = await pg.evaluate("({turn: __ft.state.turn, me: __ft.me, win: __ft.state.winner, bot: __ft.state.players[__ft.state.turn].bot})")
    if st['win'] is not None or st['turn'] != st['me'] or st['bot']: return
    cards = pg.locator('#hand .card:not(.off)'); n = await cards.count()
    for i in range(n):
        await cards.nth(i).click()
        if await pg.locator('#gOver .opt').count():
            for _ in range(4):
                opts = pg.locator('#gOver .opt')
                if await opts.count() == 0: break
                await opts.first.dispatch_event('click')
                btn = pg.locator('#prompt .btn.primary')
                if await btn.count(): await btn.first.click()
            return
        await cards.nth(i).click()
    if n:
        await cards.first.click()
        btn = pg.locator('#prompt .btn.primary')
        if await btn.count(): await btn.first.click()

async def unpass(pg):
    if await pg.locator('#passDlg[open]').count(): await pg.click('#passOk'); await pg.wait_for_timeout(400)

async def play(pg, upto):
    for _ in range(400):
        try: await take_turn(pg)
        except Exception: pass
        await pg.wait_for_timeout(150)
        st = await pg.evaluate("[__ft.state.moveCount, __ft.state.winner]")
        if st[0] >= upto or st[1] is not None: break

async def fits(pg):
    return await pg.evaluate("(() => { const m = document.querySelector('main'); return [document.documentElement.scrollHeight <= innerHeight, m.scrollHeight <= m.clientHeight + 1]; })()")

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(); errs = []
        pg = await b.new_page(viewport={'width': 390, 'height': 760})
        pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
        await pg.goto('file://' + page_path); await pg.wait_for_timeout(2500)
        t1 = await pg.evaluate("[__ft.theme, __ft.state.moveCount]"); await pg.screenshot(path=out + '-home1.png')
        await pg.wait_for_timeout(6500)
        t2 = await pg.evaluate("[__ft.theme, __ft.state.moveCount]"); await pg.screenshot(path=out + '-home2.png')
        await pg.set_viewport_size({'width': 1200, 'height': 760}); await pg.wait_for_timeout(500); await pg.screenshot(path=out + '-home-wide.png'); await pg.set_viewport_size({'width': 390, 'height': 760}); await pg.wait_for_timeout(300)
        print('home: theme', t1[0], '->', t2[0], '| demo cards played', t1[1], '->', t2[1], '| fits', await fits(pg))
        # team game against bots
        await pg.click('#homeBots'); await pg.select_option('#countSel', '4'); await pg.select_option('#teamSel', 'pairs'); await pg.click('#houseRow summary'); await pg.check('#hrJoker'); await pg.click('#startBtn')
        await pg.evaluate("__ft.setSpeed('fast')")
        print('team game:', await pg.evaluate("[__ft.atHome, __ft.theme, __ft.state.teams, __ft.state.rules.jokerBackOne]"))
        print('team boxes:', await pg.locator('#players .teamchip').count(), await pg.evaluate("[...document.querySelectorAll('#players .teamchip')].map(c => c.innerText.replace(/\\n/g, ' | '))"))
        await play(pg, 60)
        for _ in range(60):
            if await pg.evaluate("__ft.state.turn === __ft.me") and await pg.locator('#hand .card:not(.off)').count(): break
            await pg.wait_for_timeout(250)
        await pg.click('#prompt .btn:has-text("Hint")'); await pg.wait_for_timeout(200)
        print('hint:', await pg.inner_text('#prompt p'))
        await pg.screenshot(path=out + '-team.png'); print('team fits', await fits(pg))
        partner = await pg.evaluate("[...document.querySelectorAll('.step')].length")
        # menu -> home with a parked game -> resume
        n0 = await pg.evaluate("__ft.state.moveCount")
        await pg.click('#newBtn'); await pg.wait_for_timeout(1500)
        print('menu: home', await pg.evaluate("__ft.atHome"), 'resume shown', await pg.locator('#resumeBtn').is_visible())
        await pg.click('#resumeBtn'); await pg.wait_for_timeout(600)
        print('resumed same game:', await pg.evaluate("[__ft.atHome, __ft.state.teams !== null]"), 'cards', n0, '->', await pg.evaluate("__ft.state.moveCount"))
        # symbols on
        await pg.click('#optBtn'); await pg.check('#symChk'); await pg.click('#optClose'); await pg.wait_for_timeout(300)
        await pg.screenshot(path=out + '-symbols.png')
        # two colors each, against one bot
        await pg.click('#newBtn'); await pg.wait_for_timeout(1200)
        await pg.click('#homeBots'); await pg.select_option('#countSel', '2'); await pg.select_option('#teamSel', 'double'); await pg.click('#seatList .swatch >> nth=0'); await pg.click('#startBtn')
        await pg.evaluate("__ft.setSpeed('fast')")
        seen = set()
        for _ in range(260):
            try: await take_turn(pg)
            except Exception: pass
            await pg.wait_for_timeout(120); seen.add(await pg.evaluate("__ft.me"))
            if await pg.evaluate("__ft.state.moveCount") >= 40 and len(seen) > 1: break
        print('two colors: double', await pg.evaluate("[__ft.state.double, __ft.state.players.map(p => p.name), __ft.state.colors, __ft.mine]"), 'seats played by you:', sorted(seen), 'fits', await fits(pg))
        await pg.screenshot(path=out + '-double.png')
        # pass and play
        await pg.click('#newBtn'); await pg.wait_for_timeout(1200)
        await pg.click('#homePass'); await pg.select_option('#countSel', '3'); await pg.fill('#seatList input >> nth=0', 'Ann'); await pg.fill('#seatList input >> nth=1', 'Ben'); await pg.click('#startBtn'); await pg.wait_for_timeout(400)
        print('pass: cover up', await pg.locator('#passDlg[open]').count() == 1, 'hand hidden', await pg.locator('#hand .card').count() == 0, await pg.inner_text('#passDlg h2'))
        await pg.screenshot(path=out + '-pass.png')
        await play(pg, 40)
        print('pass: cards played', await pg.evaluate("__ft.state.moveCount"), 'players', await pg.evaluate("__ft.state.players.map(p => p.name)"), 'on screen', await pg.evaluate("__ft.state.players[__ft.me].name"))
        # pass and play with a bot in the middle seat; board chosen first, then colors from that board
        await unpass(pg); await pg.click('#newBtn'); await pg.wait_for_timeout(1200)
        await pg.click('#homePass'); await pg.select_option('#countSel', '3')
        await pg.select_option('#boardSel', 'walnut'); await pg.wait_for_timeout(200)
        sw = await pg.evaluate("getComputedStyle(document.querySelector('#seatList .swatch')).backgroundColor")
        await pg.fill('#seatList input >> nth=0', 'Ann'); await pg.select_option('#seatList select >> nth=1', 'bot'); await pg.fill('#seatList input >> nth=2', 'Cy')
        await pg.screenshot(path=out + '-setup.png')
        print('setup: title', await pg.inner_text('#newTitle'), '| swatch uses walnut palette', sw == 'rgb(224, 82, 99)', '| dialog fits', await pg.evaluate("(() => { const r = document.getElementById('newDlg').getBoundingClientRect(); return r.bottom <= innerHeight && document.getElementById('newDlg').scrollHeight <= document.getElementById('newDlg').clientHeight + 1 })()"))
        await pg.click('#startBtn'); await pg.wait_for_timeout(500)
        print('pass+bot: players', await pg.evaluate("__ft.state.players.map(p => [p.name, p.bot])"), 'board in game', await pg.evaluate("__ft.board"))
        await play(pg, 30)
        print('pass+bot: cards played', await pg.evaluate("__ft.state.moveCount"))
        await unpass(pg); await pg.click('#optBtn'); await pg.wait_for_timeout(200)
        print('in game: board picker hidden', await pg.locator('#themeRow').is_hidden(), 'note shown', await pg.locator('#themeLock').is_visible())
        await pg.evaluate("document.getElementById('optDlg').close()"); await unpass(pg)
        # 6 players: does the setup dialog still fit a phone?
        await pg.click('#newBtn'); await pg.wait_for_timeout(1200)
        await pg.click('#homeBots'); await pg.select_option('#countSel', '6'); await pg.wait_for_timeout(200)
        await pg.screenshot(path=out + '-setup6.png')
        print('setup 6: fits', await pg.evaluate("(() => { const d = document.getElementById('newDlg'), r = d.getBoundingClientRect(); return [r.bottom <= innerHeight, d.scrollHeight <= d.clientHeight + 1, Math.round(r.height)] })()"))
        await pg.click('#newCancel'); await pg.wait_for_timeout(300)
        await pg.screenshot(path=out + '-home2.png')
        print('home fits', await fits(pg))
        # tutorial: tap through every step
        await pg.click('#homeTut'); await pg.wait_for_timeout(700)
        steps = await pg.evaluate("__ft.tut.steps"); done = 0
        for i in range(steps):
            await pg.locator('#hand .card').first.click()
            for _ in range(6):
                opts = pg.locator('#gOver .opt')
                if await opts.count() == 0: break
                await opts.first.dispatch_event('click'); await pg.wait_for_timeout(120)
            for _ in range(40):
                if (await pg.evaluate("__ft.tut && __ft.tut.stage")) == 'done': break
                await pg.wait_for_timeout(200)
            t = await pg.evaluate("__ft.tut")
            if not t or t['stage'] != 'done': print('tutorial stuck at', i, await pg.inner_text('#tutTitle')); break
            done += 1
            if i == 1: await pg.screenshot(path=out + '-tut.png')
            if i < steps - 1: await pg.click('#tutBtns .btn.primary'); await pg.wait_for_timeout(300)
        print('tutorial: steps completed', done, 'of', steps, '| fits', await fits(pg), '| last text:', (await pg.inner_text('#tutText'))[-60:])
        await pg.click('#tutExit'); await pg.wait_for_timeout(800)
        print('tutorial exit: home', await pg.evaluate("__ft.atHome"), 'tutorial off', await pg.evaluate("__ft.tut") is None)
        print('errors', errs)
        await b.close()
asyncio.run(main())

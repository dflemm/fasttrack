# End-to-end test of the game server with real browsers: rooms, rejoin, sign-in, friends, quick match, deletion.
import sys, asyncio, subprocess, os, json
from playwright.async_api import async_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = 'http://127.0.0.1:8787/'
INIT = "window.FT_SERVER = 'same';"

async def take_turn(pg):
    st = await pg.evaluate("({turn: __ft.state.turn, me: __ft.me, win: __ft.state.winner, home: __ft.atHome})")
    if st['home'] or st['win'] is not None or st['turn'] != st['me']: return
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

PEGS = "JSON.stringify([__ft.state.turn, __ft.state.players.map(p => p.pegs.map(g => g.zone + g.idx))])"
async def settle(a, b):
    for _ in range(40):
        x, y = await a.evaluate(PEGS), await b.evaluate(PEGS)
        if x == y: return True
        await a.wait_for_timeout(500)
    return False

async def main():
    db = os.path.join(ROOT, 'build', 'test.db')
    for f in (db, db + '-wal', db + '-shm'):
        if os.path.exists(f): os.remove(f)
    srv = subprocess.Popen(['node', '--no-warnings', 'server.mjs'], cwd=os.path.join(ROOT, 'server'), env={**os.environ, 'DEV_MODE': '1', 'DB_FILE': db, 'PORT': '8787', 'ADMIN_KEY': 'test-admin-key-0123456789'}, stdout=subprocess.DEVNULL)
    await asyncio.sleep(1.5)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(); errs = []
            async def mk(w=390, h=760):
                ctx = await b.new_context(viewport={'width': w, 'height': h}); await ctx.add_init_script(INIT)
                pg = await ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e))); return pg
            A, B = await mk(), await mk()
            await A.goto(URL); await A.wait_for_function("__ft.account.user !== null", timeout=10000)
            print('guest account made:', await A.evaluate("[__ft.account.user.signedIn.length, __ft.account.user.friendCode.length]"), '| quick match button shown:', await A.locator('#homeQuick').is_visible())
            await A.evaluate("__ft.setSpeed('fast')")
            await A.click('#homeHost'); await A.fill('#nameInp', 'Devin'); await A.select_option('#boardSel', 'felt'); await A.select_option('#countSel', '3'); await A.click('#startBtn')
            await A.wait_for_function("document.getElementById('roomCode').textContent.length === 6", timeout=10000)
            code = await A.inner_text('#roomCode'); print('room from server:', code)
            await B.goto(URL + '#join-' + code); await B.evaluate("__ft.setSpeed('fast')")
            await B.screenshot(path=os.path.join(ROOT, 'build', 'shot-join.png'))
            await B.fill('#nameInp', 'Sam'); await B.click('#startBtn')
            await A.wait_for_function("__ft.net.lobby && __ft.net.lobby.players.filter(Boolean).length === 2", timeout=10000)
            print('lobby seen by host:', await A.evaluate("__ft.net.lobby.players"), 'host controls:', await A.locator('#lobbyStart').is_visible(), '| guest has none:', not await B.locator('#lobbyStart').is_visible())
            await A.click('#lobbyStart')
            await B.wait_for_function("__ft.net.started === true && !__ft.atHome", timeout=10000)
            print('board via server: host', await A.evaluate('__ft.board'), '| guest sees', await B.evaluate('__ft.board'), '| guest own choice kept', await B.evaluate('__ft.chosen'))
            for _ in range(200):
                await take_turn(A); await take_turn(B); await A.wait_for_timeout(200)
                if await A.evaluate("__ft.state.moveCount") >= 36: break
            print('boards match after', await A.evaluate("__ft.state.moveCount"), 'cards:', await settle(A, B), '| guest sees other hands:', await B.evaluate("__ft.state.players.map((p, i) => i === __ft.me ? 'own' : p.hand.length)"))
            # B reloads the page and gets back in through My games
            await B.goto(URL); await B.wait_for_function("__ft.account.user !== null", timeout=10000); await B.evaluate("__ft.setSpeed('fast')")
            await B.click('#homeGames'); await B.wait_for_selector('#gamesList li button', timeout=8000)
            print('my games:', await B.inner_text('#gamesList li .nm'))
            await B.click('#gamesList li button'); await B.wait_for_function("__ft.net.started === true && !__ft.atHome", timeout=10000)
            print('rejoined; boards match:', await settle(A, B))
            # email sign-in on A (dev mode returns the code)
            await A.evaluate("document.getElementById('homeAccount').click()"); await A.wait_for_timeout(600)
            await A.fill('#emailInp', 'devin@example.com'); await A.click('#emailSend'); await A.wait_for_selector('#codeBox:not([hidden])', timeout=5000)
            await A.click('#emailVerify'); await A.wait_for_function("__ft.account.user.signedIn.length === 1", timeout=5000)
            print('email sign-in:', await A.evaluate("__ft.account.user.signedIn"), await A.inner_text('#acctWho'))
            bcode = await B.evaluate("__ft.account.user.friendCode")
            await A.fill('#friendInp', bcode); await A.click('#friendAdd'); await A.wait_for_function("__ft.account.user.friends.length === 1", timeout=5000)
            print('friends:', await A.evaluate("__ft.account.user.friends"))
            await A.screenshot(path=os.path.join(ROOT, 'build', 'shot-account.png'))
            await A.click('#acctClose')
            await A.evaluate("document.getElementById('friendsBtn').click()"); await A.wait_for_selector('#lbBody tr:nth-child(2)', timeout=6000)
            print('leaderboard:', await A.evaluate("[...document.querySelectorAll('#lbBody tr')].map(r => r.innerText.replace(/\\t/g, ' '))"))
            await A.evaluate("document.getElementById('friendsClose').click()")
            # quick match for a third player
            C = await mk(); await C.goto(URL); await C.wait_for_function("__ft.account.user !== null", timeout=10000)
            await C.click('#homeQuick'); await C.wait_for_timeout(800); print('quick match status:', await C.inner_text('#lobbyStatus'))
            await C.wait_for_function("__ft.net.started === true && !__ft.atHome", timeout=20000)
            print('quick match started:', await C.evaluate("__ft.state.players.map(p => p.name + (p.bot ? '*' : ''))"))
            # at-your-own-pace room, then account deletion
            D = await mk(); await D.goto(URL); await D.wait_for_function("__ft.account.user !== null", timeout=10000)
            await D.click('#homeHost'); await D.fill('#nameInp', 'Dee'); await D.check('#paceChk'); await D.click('#startBtn')
            await D.wait_for_function("document.getElementById('roomCode').textContent.length === 6", timeout=10000)
            print('own-pace lobby:', await D.inner_text('#lobbyInfo')); await D.click('#lobbyStart'); await D.wait_for_function("__ft.net.started === true", timeout=8000)
            # two colors each through the server, with the guest choosing a color and the host reseating
            F, G = await mk(), await mk()
            await F.goto(URL); await F.wait_for_function("__ft.account.user !== null", timeout=10000)
            await F.click('#homeHost'); await F.fill('#nameInp', 'Anna'); await F.select_option('#countSel', '2'); await F.select_option('#teamSel', 'double'); await F.click('#startBtn')
            await F.wait_for_function("document.getElementById('roomCode').textContent.length === 6", timeout=10000)
            c2 = await F.inner_text('#roomCode'); await G.goto(URL + '#join-' + c2); await G.fill('#nameInp', 'Devin'); await G.click('#startBtn')
            await F.wait_for_function("__ft.net.lobby && __ft.net.lobby.players.filter(Boolean).length === 2", timeout=10000)
            await G.click('#lobbyList li:nth-child(2) button.swatch >> nth=0'); await F.wait_for_timeout(500)
            await F.click('#lobbyList li:nth-child(1) button[aria-label="Move down"]'); await F.wait_for_timeout(500)
            print('server lobby:', await F.evaluate("[__ft.net.lobby.players, __ft.net.lobby.colors, __ft.net.lobby.you]"))
            await F.click('#lobbyStart'); await G.wait_for_function("__ft.net.started === true && !__ft.atHome", timeout=10000)
            print('two colors via server:', await G.evaluate("[__ft.state.double, __ft.state.players.map(p => p.name), __ft.state.colors, __ft.mine, __ft.state.players.map(p => p.hand.length)]"))
            await A.evaluate("document.getElementById('newBtn').click()"); await A.wait_for_timeout(300)
            if await A.locator('#leaveDlg[open]').count(): await A.click('#leaveGo'); await A.wait_for_timeout(800)
            await A.evaluate("document.getElementById('homeAccount').click()"); await A.wait_for_timeout(500)
            # promo codes: made on the admin page's API, used once in the game, then cancelled
            adm = "(p, m, b, k) => fetch(p, {method: m, headers: {'content-type': 'application/json', 'x-admin-key': k}, body: b ? JSON.stringify(b) : undefined}).then(async r => [r.status, await r.json()])"
            bad = await A.evaluate("(%s)('/admin/promo', 'POST', {note: 'x'}, 'wrong-key')" % adm)
            made = await A.evaluate("(%s)('/admin/promo', 'POST', {note: 'Aunt Sue'}, 'test-admin-key-0123456789')" % adm); code = made[1]['code']
            await A.fill('#promoInp', 'nope-1234'); await A.click('#promoGo'); await A.wait_for_timeout(400); wrong = await A.inner_text('#acctMsg')
            await A.fill('#promoInp', code[:2] + '-' + code[2:6].lower() + '-' + code[6:]); await A.click('#promoGo'); await A.wait_for_function("__ft.account.user.premium === true", timeout=5000)
            again = await B.evaluate("(c) => fetch('/promo/redeem', {method: 'POST', headers: {'content-type': 'application/json', authorization: 'Bearer ' + __ft.account.token}, body: JSON.stringify({code: c})}).then(async r => [r.status, (await r.json()).error])", code)
            listed = await A.evaluate("(%s)('/admin/promos', 'GET', null, 'test-admin-key-0123456789')" % adm)
            print('promo: wrong key', bad[0], '| made', len(code), 'chars | bad code says:', wrong, '| premium', await A.evaluate("[__ft.account.user.premium, __ft.premium]"), '| second player:', again, '| listed:', [(c['note'], c['used_name']) for c in listed[1]['codes']], '| admin page', await A.evaluate("fetch('/admin').then(r => r.status)"))
            await A.evaluate("(%s)('/admin/promo/revoke', 'POST', {code: '%s'}, 'test-admin-key-0123456789')" % (adm, code))
            print('promo cancelled: premium now', await A.evaluate("fetch('/me', {headers: {authorization: 'Bearer ' + __ft.account.token}}).then(r => r.json()).then(j => j.user.premium)"))
            old = await A.evaluate("__ft.account.user.id")
            await A.click('#acctDelete'); await A.click('#acctDelete'); await A.wait_for_function("__ft.account.user && __ft.account.user.id !== '%s'" % old, timeout=8000)
            print('account deleted, new guest:', await A.evaluate("[__ft.account.user.signedIn.length, __ft.account.user.friends.length]"), '| B no longer lists them:', await B.evaluate("fetch('/me', {headers: {authorization: 'Bearer ' + __ft.account.token}}).then(r => r.json()).then(j => j.user.friends.length)"))
            print('errors', errs)
            await b.close()
    finally:
        srv.kill()
asyncio.run(main())

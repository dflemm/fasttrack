# End-to-end test of the game server with real browsers: rooms, rejoin, sign-in, friends, quick match, deletion.
import sys, asyncio, subprocess, os, json
from playwright.async_api import async_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = 'http://127.0.0.1:8787/'
async def setname(pg, name):
    # With a server, a name is changed only in Account.
    await pg.wait_for_function("__ft.account.user !== null", timeout=10000)
    await pg.evaluate("document.getElementById('homeAccount').click()"); await pg.wait_for_selector('#acctDlg[open]', timeout=5000)
    await pg.fill('#acctName', name); await pg.click('#acctSave'); await pg.wait_for_function("__ft.account.user.name === '%s'" % name, timeout=5000)
    await pg.evaluate("document.getElementById('acctDlg').close()")

INIT = "window.FT_SERVER = 'same'; try { if (!window.__firstVisit) localStorage.setItem('ft-welcomed', '1'); } catch (e) {}"
FIRST = "window.FT_SERVER = 'same'; window.__firstVisit = true;"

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
            await A.wait_for_timeout(400); await A.screenshot(path=os.path.join(ROOT, 'build', 'shot-home-guest.png'))
            print('guest sees:', await A.inner_text('#homeAccount'), '|', await A.inner_text('#guestLine'), '| fits', await A.evaluate("(() => { const m = document.querySelector('main'); return [document.documentElement.scrollHeight <= innerHeight, m.scrollHeight <= m.clientHeight + 1]; })()"))
            await A.click('#guestLine'); await A.wait_for_selector('#acctDlg[open]', timeout=5000); await A.wait_for_timeout(400); await A.screenshot(path=os.path.join(ROOT, 'build', 'shot-signin2.png')); await A.click('#acctClose')
            print('guest account made:', await A.evaluate("[__ft.account.user.signedIn.length, __ft.account.user.friendCode.length]"), '| quick match button shown:', await A.locator('#homeQuick').is_visible())
            await A.evaluate("__ft.setSpeed('fast')")
            await A.click('#homeHost'); await setname(A, 'Devin'); await A.select_option('#boardSel', 'felt'); await A.select_option('#countSel', '3'); await A.click('#startBtn')
            await A.wait_for_function("document.getElementById('roomCode').textContent.length === 6", timeout=10000)
            code = await A.inner_text('#roomCode'); print('room from server:', code)
            await B.goto(URL + '#join-' + code); await B.evaluate("__ft.setSpeed('fast')")
            await B.screenshot(path=os.path.join(ROOT, 'build', 'shot-join.png'))
            await setname(B, 'Sam'); await B.click('#startBtn')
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
            await A.screenshot(path=os.path.join(ROOT, 'build', 'shot-account.png'))
            box = await A.evaluate("(() => { const d = document.getElementById('acctDelete').getBoundingClientRect(), r = document.getElementById('acctDlg').getBoundingClientRect(); return [Math.round(r.right - d.right), getComputedStyle(document.getElementById('acctDelete')).backgroundColor, !!document.querySelector('#acctDelete svg')]; })()")
            await A.click('#acctClose'); await A.wait_for_timeout(300)
            print('signed in: button says', await A.inner_text('#homeAccount'), '| home shows:', await A.inner_text('#signedAs'), '| guest line hidden:', not await A.locator('#guestLine').is_visible())
            await A.screenshot(path=os.path.join(ROOT, 'build', 'shot-home-signed.png'))
            # friends screen: add a friend, then start a game with them without typing a code
            bcode = await B.evaluate("__ft.account.user.friendCode")
            await A.evaluate("document.getElementById('newBtn').click()"); await A.wait_for_timeout(300)
            if await A.locator('#leaveDlg[open]').count(): await A.click('#leaveGo')
            await A.wait_for_function("__ft.atHome", timeout=5000); await A.wait_for_timeout(400)
            await A.screenshot(path=os.path.join(ROOT, 'build', 'shot-home-signed.png'))
            await A.click('#palsBtn'); await A.wait_for_selector('#palsDlg[open]', timeout=5000)
            await A.fill('#friendInp', bcode); await A.click('#friendAdd'); await A.wait_for_function("__ft.account.user.friends.length === 1", timeout=5000)
            print('friends:', await A.evaluate("__ft.account.user.friends"))
            await B.evaluate("document.getElementById('newBtn').click()"); await B.wait_for_timeout(300)
            if await B.locator('#leaveDlg[open]').count(): await B.click('#leaveGo')
            await B.wait_for_function("__ft.atHome", timeout=5000); await B.wait_for_timeout(500)
            await A.click('#friendList input[type=checkbox]'); await A.wait_for_timeout(200)
            await A.screenshot(path=os.path.join(ROOT, 'build', 'shot-friends.png'))
            btn = await A.inner_text('#palsPlay'); await A.click('#palsPlay')
            await A.wait_for_function("document.getElementById('roomCode').textContent.length === 6", timeout=10000)
            await B.wait_for_selector('#inviteDlg[open]', timeout=8000); inv = await B.inner_text('#inviteTitle'); await B.click('#inviteJoin')
            await A.wait_for_function("__ft.net.lobby && __ft.net.lobby.players.filter(Boolean).length === 2", timeout=10000)
            print('play with friends:', btn, '| host status:', await A.inner_text('#lobbyStatus'), '| friend saw:', inv, '| room now has:', await A.evaluate("__ft.net.lobby.players"))
            await A.click('#lobbyLeave'); await B.wait_for_timeout(600)
            if await B.locator('#lobbyDlg[open]').count(): await B.click('#lobbyLeave')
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
            await D.click('#homeHost'); await setname(D, 'Dee'); await D.click('#startBtn')
            await D.wait_for_function("document.getElementById('roomCode').textContent.length === 6", timeout=10000)
            print('own-pace lobby:', await D.inner_text('#lobbyInfo')); await D.click('#lobbyStart'); await D.wait_for_function("__ft.net.started === true", timeout=8000)
            # My games: Rejoin, the closing-time note, and leaving a game for good
            await D.evaluate("document.getElementById('newBtn').click()"); await D.wait_for_timeout(300)
            if await D.locator('#leaveDlg[open]').count(): await D.click('#leaveGo'); await D.wait_for_timeout(800)
            await D.click('#homeGames'); await D.wait_for_selector('#gamesList li button', timeout=8000)
            labels = await D.evaluate("[...document.querySelectorAll('#gamesList li button')].map(b => b.textContent)"); note = await D.inner_text('#gamesNote')
            await D.screenshot(path=os.path.join(ROOT, 'build', 'shot-games.png'))
            await D.click('#gamesList li button >> nth=1'); once = await D.inner_text('#gamesList li button >> nth=1'); await D.click('#gamesList li button >> nth=1'); await D.wait_for_timeout(900)
            print('my games buttons:', labels, '|', note, '| confirm text:', once, '| after leaving:', await D.inner_text('#gamesList'))
            await D.click('#gamesClose')
            # two colors each through the server, with the guest choosing a color and the host reseating
            F, G = await mk(), await mk()
            await F.goto(URL); await F.wait_for_function("__ft.account.user !== null", timeout=10000)
            await F.click('#homeHost'); await setname(F, 'Anna'); await F.select_option('#countSel', '2'); await F.select_option('#teamSel', 'double'); await F.click('#startBtn')
            await F.wait_for_function("document.getElementById('roomCode').textContent.length === 6", timeout=10000)
            c2 = await F.inner_text('#roomCode'); await G.goto(URL + '#join-' + c2); await setname(G, 'Devin'); await G.click('#startBtn')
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
            view = await A.evaluate("[document.getElementById('signBox').hidden, document.getElementById('outBox').hidden]")
            await A.click('#acctDelete'); await A.wait_for_selector('#delDlg[open]', timeout=4000); ask = await A.inner_text('#delShow')
            await A.fill('#delInp', 'wrong@example.com'); off = await A.locator('#delGo').is_disabled()
            await A.screenshot(path=os.path.join(ROOT, 'build', 'shot-delete.png'))
            await A.fill('#delInp', 'Devin@Example.com'); await A.click('#delGo'); await A.wait_for_function("__ft.account.user && __ft.account.user.id !== '%s'" % old, timeout=8000); await A.wait_for_timeout(300)
            print('account screen when signed in [sign-in hidden, sign-out hidden]:', view, '| delete asks:', ask, '| wrong email keeps button off:', off, '| dialogs closed after:', await A.locator('dialog[open]').count() == 0)
            print('account deleted, new guest:', await A.evaluate("[__ft.account.user.signedIn.length, __ft.account.user.friends.length]"), '| B no longer lists them:', await B.evaluate("fetch('/me', {headers: {authorization: 'Bearer ' + __ft.account.token}}).then(r => r.json()).then(j => j.user.friends.length)"))
            # connection: a link left idle on the home screen must still work, and a drop in the waiting room heals itself
            H = await mk(); await H.goto(URL); await H.wait_for_function("__ft.account.user !== null", timeout=10000)
            await H.click('#homeHost'); await H.click('#startBtn'); await H.wait_for_function("document.getElementById('roomCode').textContent.length === 6", timeout=10000)
            await H.click('#lobbyLeave'); await H.wait_for_timeout(21000)
            await H.click('#homeHost'); await H.click('#startBtn'); await H.wait_for_timeout(9000)
            c1 = await H.inner_text('#roomCode'); st1 = await H.inner_text('#lobbyStatus')
            # a guest is in the room when the host's link drops: the room and its code must survive
            Gx = await mk(); await Gx.goto(URL + '#join-' + c1); await Gx.wait_for_function("__ft.account.user !== null", timeout=10000); await Gx.click('#startBtn')
            await H.wait_for_function("__ft.net.lobby && __ft.net.lobby.players.filter(Boolean).length === 2", timeout=10000)
            await H.evaluate("__ft.dropServer()"); await H.wait_for_timeout(300); mid = await H.inner_text('#lobbyStatus')
            await H.wait_for_function("__ft.srvOpen === true && __ft.net.lobby && __ft.net.owner === true", timeout=15000); await H.wait_for_timeout(500)
            print('idle 21s then host again: code', len(c1), '| status:', st1, '| host link dropped:', mid, '| same room kept:', (await H.inner_text('#roomCode')) == c1, '| still host:', await H.locator('#lobbyStart').is_visible(), '| players:', await H.evaluate("__ft.net.lobby.players.filter(Boolean).length"), '| guest still in:', await Gx.locator('#lobbyDlg[open]').count() == 1)
            await Gx.click('#lobbyLeave')
            await H.click('#lobbyLeave')
            # first visit: the one-time welcome card
            async def first():
                ctx = await b.new_context(viewport={'width': 390, 'height': 760}); await ctx.add_init_script(FIRST)
                pg = await ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e))); await pg.goto(URL); return pg
            W = await first(); await W.wait_for_selector('#welcomeDlg[open]', timeout=8000)
            await W.screenshot(path=os.path.join(ROOT, 'build', 'shot-welcome.png'))
            how = await W.inner_text('#welcomeHow')
            await W.click('#welcomeSign'); await W.wait_for_selector('#acctDlg[open]', timeout=5000); await W.wait_for_timeout(500)
            only = [await W.inner_text('#acctTitle'), await W.locator('#signBox').is_visible(), await W.locator('#premiumBox').is_visible()]
            await W.screenshot(path=os.path.join(ROOT, 'build', 'shot-signin.png'))
            await W.fill('#emailInp', 'wendy@example.com'); await W.click('#emailSend'); await W.wait_for_selector('#codeBox:not([hidden])', timeout=5000)
            await W.click('#emailVerify'); await W.wait_for_function("__ft.account.user.signedIn.length === 1", timeout=5000); await W.wait_for_timeout(300)
            after = [await W.inner_text('#acctTitle'), await W.locator('#premiumBox').is_visible()]
            await W.screenshot(path=os.path.join(ROOT, 'build', 'shot-account2.png'))
            await W.click('#signOut'); await W.wait_for_selector('#outDlg[open]', timeout=4000); await W.click('#outNo'); still = await W.evaluate("__ft.account.user.signedIn.length")
            await W.click('#signOut'); await W.click('#outGo'); await W.wait_for_function("__ft.account.user && __ft.account.user.signedIn.length === 0", timeout=8000); await W.wait_for_timeout(300)
            print('sign out: cancel keeps you signed in:', still == 1, '| after confirming: guest, account screen closed:', await W.locator('#acctDlg[open]').count() == 0, '| signed-in line hidden:', not await W.locator('#signedAs').is_visible())
            await W.evaluate("document.getElementById('homeAccount').click()"); await W.wait_for_selector('#acctDlg[open]', timeout=5000); await W.wait_for_timeout(400)
            await W.fill('#emailInp', 'wendy@example.com'); await W.click('#emailSend'); await W.wait_for_selector('#codeBox:not([hidden])', timeout=5000); await W.click('#emailVerify'); await W.wait_for_function("__ft.account.user.signedIn.length === 1", timeout=5000)
            await W.evaluate("document.getElementById('acctDlg').close()")
            await W.reload(); await W.wait_for_function("__ft.account.user !== null", timeout=8000); await W.wait_for_timeout(1200)
            print('welcome:', how, '| sign-in view', only, '| after signing in', after, '| shown again after reload:', await W.locator('#welcomeDlg[open]').count() == 1)
            G2 = await first(); await G2.wait_for_selector('#welcomeDlg[open]', timeout=8000); await G2.click('#welcomeGuest')
            await G2.reload(); await G2.wait_for_function("__ft.account.user !== null", timeout=8000); await G2.wait_for_timeout(1200)
            print('welcome, guest: shown again after reload:', await G2.locator('#welcomeDlg[open]').count() == 1, '| still a guest:', await G2.evaluate("__ft.account.user.signedIn.length === 0"))
            J = await b.new_context(viewport={'width': 390, 'height': 760}); await J.add_init_script(FIRST); JP = await J.new_page(); await JP.goto(URL + '#join-ABCDEF'); await JP.wait_for_timeout(1800)
            print('welcome skipped on an invite link:', await JP.locator('#welcomeDlg[open]').count() == 0, '| join dialog open:', await JP.locator('#newDlg[open]').count() == 1)
            print('name: box hidden in host dialog', await A.evaluate("(() => { document.getElementById('homeHost').click(); const h = document.getElementById('nameRow').hidden, t = document.getElementById('nameNote').textContent; document.getElementById('newDlg').close(); return [h, t]; })()"))
            print('errors', errs)
            await b.close()
    finally:
        srv.kill()
if __name__ == '__main__': asyncio.run(main())

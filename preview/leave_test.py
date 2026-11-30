# Leaving a live game: a bot must take the seat, and the player must be able to come back and take over.
import sys, asyncio, subprocess, os
from playwright.async_api import async_playwright
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from server_test import ROOT, INIT, take_turn, setname
URL = 'http://127.0.0.1:8786/'
async def main():
    db = os.path.join(ROOT, 'build', 'leave.db')
    for f in (db, db + '-wal', db + '-shm'):
        if os.path.exists(f): os.remove(f)
    srv = subprocess.Popen(['node', '--no-warnings', 'server.mjs'], cwd=os.path.join(ROOT, 'server'), env={**os.environ, 'DEV_MODE': '1', 'DB_FILE': db, 'PORT': '8786'}, stdout=subprocess.DEVNULL)
    await asyncio.sleep(1.5)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(); errs = []
            async def mk():
                ctx = await b.new_context(viewport={'width': 390, 'height': 760}); await ctx.add_init_script(INIT)
                pg = await ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e))); await pg.goto(URL); await pg.wait_for_function("__ft.account.user !== null", timeout=10000); await pg.evaluate("__ft.setSpeed('fast')"); return pg
            A, B = await mk(), await mk()
            await setname(A, 'Devin'); await setname(B, 'Sam')
            await A.click('#homeHost'); await A.select_option('#countSel', '2'); await A.select_option('#timerSel', '90'); await A.click('#startBtn')
            await A.wait_for_function("document.getElementById('roomCode').textContent.length === 6", timeout=10000); code = await A.inner_text('#roomCode')
            await B.evaluate("document.getElementById('homeJoin').click()"); await B.fill('#codeInp', code); await B.click('#startBtn')
            await A.wait_for_function("__ft.net.lobby && __ft.net.lobby.players.filter(Boolean).length === 2", timeout=10000)
            await A.click('#lobbyStart'); await B.wait_for_function("__ft.net.started === true && !__ft.atHome", timeout=10000)
            seatB = await B.evaluate("__ft.me")
            for _ in range(12):
                await take_turn(A); await take_turn(B); await A.wait_for_timeout(250)
            before = await A.evaluate("__ft.state.moveCount")
            # B leaves through the Menu
            await B.evaluate("document.getElementById('newBtn').click()"); await B.wait_for_timeout(300)
            if await B.locator('#leaveDlg[open]').count(): await B.click('#leaveGo')
            await B.wait_for_timeout(800)
            played_by_bot = 0; last = await A.evaluate("JSON.stringify(__ft.state.players[%d].pegs)" % seatB); turns_b = 0
            for _ in range(140):
                await take_turn(A); await A.wait_for_timeout(250)
                st = await A.evaluate("[__ft.state.turn, __ft.state.moveCount]")
                if st[1] - before >= 14: break
            after = await A.evaluate("__ft.state.moveCount")
            print('B left at card', before, '| cards played since:', after - before, '| A sees B marked away:', await A.evaluate("document.getElementById('players').textContent"))
            # B comes back through My games
            await B.click('#homeGames'); await B.wait_for_selector('#gamesList li button', timeout=8000); await B.click('#gamesList li button')
            await B.wait_for_function("__ft.net.started === true && !__ft.atHome", timeout=10000)
            m0 = await B.evaluate("__ft.state.moveCount"); took = False
            for _ in range(80):
                st = await B.evaluate("[__ft.state.turn, __ft.me, __ft.state.moveCount]")
                if st[0] == st[1]:
                    await B.wait_for_timeout(9500)  # longer than the stand-in delay: a bot must NOT play for a player who is back
                    st2 = await B.evaluate("[__ft.state.turn, __ft.me, __ft.state.moveCount]")
                    took = st2[0] == st2[1] and st2[2] == st[2]
                    await take_turn(B); break
                await take_turn(A); await A.wait_for_timeout(250)
            print('B rejoined | server waited for B instead of playing for them:', took, '| A sees:', await A.evaluate("document.getElementById('players').textContent"), '| errors', errs)
            # now the host (the person who made the room) leaves instead
            m1 = await B.evaluate("__ft.state.moveCount")
            await A.evaluate("document.getElementById('newBtn').click()"); await A.wait_for_timeout(300)
            if await A.locator('#leaveDlg[open]').count(): await A.click('#leaveGo')
            for _ in range(120):
                await take_turn(B); await B.wait_for_timeout(250)
                if (await B.evaluate("__ft.state.moveCount")) - m1 >= 10: break
            print('host left | cards played since:', (await B.evaluate("__ft.state.moveCount")) - m1, '| B sees:', await B.evaluate("document.getElementById('players').textContent"))
            await A.click('#homeGames'); await A.wait_for_selector('#gamesList li button', timeout=8000); await A.click('#gamesList li button')
            await A.wait_for_function("__ft.net.started === true && !__ft.atHome", timeout=10000); await B.wait_for_timeout(600)
            print('host rejoined | B sees:', await B.evaluate("document.getElementById('players').textContent"), '| errors', errs)
            await b.close()
    finally:
        srv.terminate()
asyncio.run(main())

# Store and ads, tested without a phone: a stand-in for RevenueCat's web service, and stand-ins for the two app plugins
# inside the page. This proves the game and server logic. It cannot prove the real plugins or stores behave the same.
import sys, asyncio, subprocess, os, json, threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from playwright.async_api import async_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
URL = 'http://127.0.0.1:8785/'
BOUGHT = {}   # app user id -> set of product ids, as "RevenueCat" knows them
class RC(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        uid = self.path.rsplit('/', 1)[-1]
        ok = self.headers.get('authorization') == 'Bearer sk_test_secret'
        items = BOUGHT.get(uid, set())
        body = {'subscriber': {'entitlements': {i: {'expires_date': None, 'product_identifier': i, 'purchase_date': '2026-12-01T00:00:00Z'} for i in items}, 'non_subscriptions': {i: [{'id': 'x', 'store': 'play_store'}] for i in items}}}
        self.send_response(200 if ok else 401); self.send_header('content-type', 'application/json'); self.send_header('access-control-allow-origin', '*'); self.end_headers(); self.wfile.write(json.dumps(body if ok else {}).encode())
    def do_POST(self):  # the test's own back door: the fake plugin "buys" by posting here
        n = int(self.headers.get('content-length', 0)); d = json.loads(self.rfile.read(n) or b'{}')
        s = BOUGHT.setdefault(d['user'], set()); (s.add if d.get('buy', True) else s.discard)(d['item'])
        self.send_response(200); self.send_header('access-control-allow-origin', '*'); self.end_headers(); self.wfile.write(b'{}')
    def do_OPTIONS(self):
        self.send_response(204); self.send_header('access-control-allow-origin', '*'); self.send_header('access-control-allow-headers', 'content-type, authorization'); self.end_headers()
FAKE = """
window.FT_SERVER = 'same'; window.FT_STORE = { revenuecatAndroidKey: 'goog_test', testAds: true };
try { localStorage.setItem('ft-welcomed', '1'); } catch (e) {}
window.__calls = [];
(() => {
  let user = null; const log = (n, a) => { window.__calls.push([n, a]); };
  const info = async () => { const r = await fetch('http://127.0.0.1:8784/v1/subscribers/' + user, { headers: { authorization: 'Bearer sk_test_secret' } }).then((x) => x.json()); const act = {}; for (const k of Object.keys(r.subscriber.entitlements)) act[k] = { identifier: k, isActive: true }; return { entitlements: { active: act, all: act }, allPurchasedProductIdentifiers: Object.keys(act) }; };
  const Purchases = {
    configure: async (o) => { log('configure', o); user = o.appUserID; },
    logIn: async (o) => { log('logIn', o); user = o.appUserID; return { customerInfo: await info(), created: false }; },
    getProducts: async (o) => { log('getProducts', o); return { products: o.productIdentifiers.map((id) => ({ identifier: id, title: id, priceString: id === 'remove_ads' ? 'US$2.99' : 'US$3.99', price: 3.99, currencyCode: 'USD' })) }; },
    purchaseStoreProduct: async (o) => { log('purchaseStoreProduct', o.product.identifier); if (window.__cancel) { const e = new Error('cancelled'); e.userCancelled = true; e.code = '1'; throw e; }
      await fetch('http://127.0.0.1:8784/buy', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ user, item: o.product.identifier }) }); return { productIdentifier: o.product.identifier, customerInfo: await info() }; },
    restorePurchases: async () => { log('restorePurchases'); return { customerInfo: await info() }; },
    getCustomerInfo: async () => { log('getCustomerInfo'); return { customerInfo: await info() }; },
  };
  const AdMob = {
    initialize: async (o) => log('ad.initialize', o), requestConsentInfo: async () => { log('ad.requestConsentInfo'); return { status: 'NOT_REQUIRED', canRequestAds: true, isConsentFormAvailable: false, privacyOptionsRequirementStatus: 'NOT_REQUIRED' }; },
    showConsentForm: async () => { log('ad.showConsentForm'); return { canRequestAds: true }; }, trackingAuthorizationStatus: async () => ({ status: 'authorized' }), requestTrackingAuthorization: async () => {},
    addListener: (n) => { log('ad.addListener', n); return { remove() {} }; },
    prepareInterstitial: async (o) => { log('ad.prepareInterstitial', o); return {}; }, showInterstitial: async () => { log('ad.showInterstitial'); }, showPrivacyOptionsForm: async () => {},
  };
  if (!window.__web) window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: { Purchases, AdMob } };
})();
"""
calls = lambda pg, name: pg.evaluate("(n) => window.__calls.filter((c) => c[0] === n).length", name)
async def finish_game(pg, n=2):
    await pg.evaluate("__ft.newGame(%d)" % n); await pg.wait_for_timeout(5200)   # long enough for the ad to be fetched in the background
    await pg.evaluate("__ft.showWin(__ft.me)"); await pg.wait_for_selector('#winDlg[open]', timeout=4000)
    await pg.click('#winHome'); await pg.wait_for_timeout(900)
async def main():
    db = os.path.join(ROOT, 'build', 'store.db')
    os.makedirs(os.path.dirname(db), exist_ok=True)
    for f in (db, db + '-wal', db + '-shm'):
        if os.path.exists(f): os.remove(f)
    rc = HTTPServer(('127.0.0.1', 8784), RC); threading.Thread(target=rc.serve_forever, daemon=True).start()
    srv = subprocess.Popen(['node', '--no-warnings', 'server.mjs'], cwd=os.path.join(ROOT, 'server'), stdout=subprocess.DEVNULL,
        env={**os.environ, 'DEV_MODE': '1', 'DB_FILE': db, 'PORT': '8785', 'REVENUECAT_SECRET': 'sk_test_secret', 'REVENUECAT_API': 'http://127.0.0.1:8784', 'REVENUECAT_WEBHOOK_AUTH': 'hook-secret-123', 'ADMIN_KEY': 'test-admin-key-0123456789'})
    await asyncio.sleep(1.5)
    try:
        async with async_playwright() as p:
            b = await p.chromium.launch(); errs = []
            async def mk(web=False):
                ctx = await b.new_context(viewport={'width': 390, 'height': 760}); await ctx.add_init_script(('window.__web = true;' if web else '') + FAKE)
                pg = await ctx.new_page(); pg.on('pageerror', lambda e: errs.append(str(e))); await pg.goto(URL); await pg.wait_for_function("__ft.account.user !== null", timeout=10000); await pg.wait_for_timeout(600); return pg
            A = await mk(); uid = await A.evaluate("__ft.account.user.id")
            print('app start: store open', await A.evaluate("__ft.store.open"), '| store button shown', await A.locator('#storeBtn').is_visible(), '| purchases set up for this account', (await A.evaluate("window.__calls.find((c) => c[0] === 'configure')[1]")) == {'apiKey': 'goog_test', 'appUserID': uid})
            await A.click('#homeBots'); await A.wait_for_timeout(300)
            locked = await A.evaluate("[...document.getElementById('boardSel').options].filter((o) => o.disabled).map((o) => o.value)")
            print('boards locked for a new player:', locked, '| hint shown', await A.locator('#boardHint').is_visible(), '| board in use', await A.evaluate("__ft.chosen"))
            await A.click('#newCancel')
            # an ad follows a finished game against bots
            await finish_game(A)
            print('after a bots game: ad shown', await calls(A, 'ad.showInterstitial'), 'time | consent asked first', await calls(A, 'ad.requestConsentInfo') == 1, '| ad request:', await A.evaluate("window.__calls.find((c) => c[0] === 'ad.prepareInterstitial')[1]"))
            # pass and play: no ad
            await A.click('#homePass'); await A.click('#startBtn'); await A.wait_for_timeout(5200); await A.evaluate("__ft.showWin(0)"); await A.wait_for_selector('#winDlg[open]'); await A.click('#winHome'); await A.wait_for_timeout(700)
            print('after pass and play: ads shown so far', await calls(A, 'ad.showInterstitial'), '(still 1)')
            # the store
            await A.click('#storeBtn'); await A.wait_for_selector('#storeList li button', timeout=6000); await A.wait_for_timeout(400)
            print('store message on opening:', repr(await A.inner_text('#storeMsg')))
            print('store lists:', await A.evaluate("[...document.querySelectorAll('#storeList li')].map((l) => l.textContent)"), '| products asked for:', await A.evaluate("window.__calls.find((c) => c[0] === 'getProducts')[1]"))
            await A.screenshot(path=os.path.join(ROOT, 'build', 'shot-store.png'))
            await A.evaluate("window.__cancel = true"); await A.click('#storeList li button >> nth=0'); await A.wait_for_timeout(500)
            print('cancelled purchase: message', repr(await A.inner_text('#storeMsg')), '| owned', await A.evaluate("__ft.store.owned"))
            await A.evaluate("window.__cancel = false"); await A.click('#storeList li button >> nth=0'); await A.wait_for_function("__ft.store.owned.includes('premium_boards')", timeout=6000); await A.wait_for_timeout(500)
            print('bought premium boards: message', repr(await A.inner_text('#storeMsg')), '| server record', await A.evaluate("__ft.account.user.owned"), '| row now says', await A.evaluate("document.querySelector('#storeList li').textContent"))
            await A.click('#storeClose'); await A.click('#homeBots'); await A.wait_for_timeout(300)
            print('boards locked now:', await A.evaluate("[...document.getElementById('boardSel').options].filter((o) => o.disabled).length"), '| can pick felt', (await A.select_option('#boardSel', 'felt')) == ['felt'])
            await A.click('#newCancel'); await finish_game(A)
            print('still sees ads until Remove ads is bought: ads shown', await calls(A, 'ad.showInterstitial'))
            await A.click('#storeBtn'); await A.wait_for_selector('#storeList li button', timeout=6000); await A.click('#storeList li button'); await A.wait_for_function("__ft.store.owned.includes('remove_ads')", timeout=6000)
            await A.click('#storeClose'); await finish_game(A)
            print('after buying Remove ads: ads shown', await calls(A, 'ad.showInterstitial'), '(still 2) | wanted', await A.evaluate("__ft.store.wanted"))
            # the same account on the web: owns everything, cannot buy
            tok = await A.evaluate("__ft.account.token")
            W = await b.new_context(viewport={'width': 390, 'height': 760}); await W.add_init_script("window.__web = true;" + FAKE + "try { localStorage.setItem('ft-token', '%s'); } catch (e) {}" % tok)
            WP = await W.new_page(); WP.on('pageerror', lambda e: errs.append(str(e))); await WP.goto(URL); await WP.wait_for_function("__ft.account.user !== null", timeout=10000); await WP.wait_for_timeout(500)
            await WP.click('#storeBtn'); await WP.wait_for_timeout(700)
            print('same account on the web: owned', await WP.evaluate("__ft.store.owned"), '| buy buttons', await WP.locator('#storeList li button').count(), '| restore hidden', await WP.locator('#storeRestore').is_hidden())
            # a brand-new web player sees the note instead of prices
            N = await mk(web=True); await N.click('#storeBtn'); await N.wait_for_timeout(600)
            print('new web player: buy buttons', await N.locator('#storeList li button').count(), '| note:', await N.inner_text('#storeNote'))
            # a refund reaches the server through the webhook
            BOUGHT[uid].discard('premium_boards')
            bad = await A.evaluate("fetch('/store/webhook', {method: 'POST', headers: {'content-type': 'application/json', authorization: 'wrong'}, body: JSON.stringify({event: {app_user_id: '%s'}})}).then((r) => r.status)" % uid)
            good = await A.evaluate("fetch('/store/webhook', {method: 'POST', headers: {'content-type': 'application/json', authorization: 'hook-secret-123'}, body: JSON.stringify({event: {type: 'CANCELLATION', app_user_id: '%s'}})}).then((r) => r.status)" % uid)
            print('webhook: wrong secret', bad, '| right secret', good, '| server record after refund', await A.evaluate("fetch('/me', {headers: {authorization: 'Bearer ' + __ft.account.token}}).then((r) => r.json()).then((j) => j.user.owned)"))
            # a promo code covers everything, including ads
            P = await mk(); pid = await P.evaluate("__ft.account.user.id")
            code = await P.evaluate("fetch('/admin/promo', {method: 'POST', headers: {'content-type': 'application/json', 'x-admin-key': 'test-admin-key-0123456789'}, body: '{}'}).then((r) => r.json()).then((j) => j.code)")
            await P.evaluate("(c) => fetch('/promo/redeem', {method: 'POST', headers: {'content-type': 'application/json', authorization: 'Bearer ' + __ft.account.token}, body: JSON.stringify({code: c})})", code)
            await P.reload(); await P.wait_for_function("__ft.account.user !== null && __ft.store.premium === true", timeout=10000); await finish_game(P)
            await P.click('#storeBtn'); await P.wait_for_timeout(600)
            print('promo-code player: ads shown', await calls(P, 'ad.showInterstitial'), '| ad system started', await calls(P, 'ad.initialize'), '| store rows', await P.evaluate("[...document.querySelectorAll('#storeList .have')].length"), 'marked yours | buy buttons', await P.locator('#storeList li button').count())
            print('errors', errs)
            await b.close()
    finally:
        srv.terminate(); rc.shutdown()
if __name__ == '__main__': asyncio.run(main())

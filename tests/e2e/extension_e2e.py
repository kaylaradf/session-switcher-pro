import json
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright

from test_server import start_test_server

ROOT_DIR = Path(__file__).resolve().parents[2]
DIST_DIR = ROOT_DIR / "dist"
ARTIFACT_DIR = Path(
    "/home/antigravity/.gemini/jetski/brain/v1/default/jetski_remote_agents_3p_devbox/a5198223-6230-4d62-a408-4ce39117cd3b"
)


def wait_for_loading_done(panel_page, timeout_ms=15000):
    panel_page.wait_for_function(
        "() => document.getElementById('loadingOverlay')?.classList.contains('hidden')",
        timeout=timeout_ms,
    )


def main():
    assert DIST_DIR.exists(), f"Missing build directory: {DIST_DIR}"
    server, port = start_test_server()
    base_url = f"http://127.0.0.1:{port}/"
    print(f"[E2E] Started mock strict-auth server at {base_url}")

    user_data_dir = tempfile.mkdtemp(prefix="ss-v21-e2e-")
    app_errors = []
    ui_errors = []

    with sync_playwright() as p:
        context = p.chromium.launch_persistent_context(
            user_data_dir,
            headless=False,
            args=[
                f"--disable-extensions-except={DIST_DIR}",
                f"--load-extension={DIST_DIR}",
                "--no-sandbox",
                "--disable-dev-shm-usage",
            ],
        )

        try:
            # 1. Verify Service Worker boots cleanly & sidePanel API is enabled
            sw = (
                context.service_workers[0]
                if context.service_workers
                else context.wait_for_event("serviceworker", timeout=10000)
            )
            ext_id = sw.url.split("/")[2]
            print(f"[E2E] Extension Service Worker active: id={ext_id}")

            # 2. Open mock strict app tab & resolve its Chrome tabId
            app_page = context.pages[0] if context.pages else context.new_page()
            app_page.on("pageerror", lambda err: app_errors.append(str(err)))
            app_page.goto(base_url, wait_until="domcontentloaded")

            panel_page = context.new_page()
            panel_page.set_viewport_size({"width": 390, "height": 760})
            panel_page.on("pageerror", lambda err: ui_errors.append(str(err)))
            panel_page.goto(f"chrome-extension://{ext_id}/pages/switching.html")

            app_tab_id = panel_page.evaluate(
                """async (targetUrl) => {
                    const tabs = await chrome.tabs.query({});
                    const match = tabs.find(t => t.url && t.url.startsWith(targetUrl));
                    return match ? match.id : null;
                }""",
                base_url,
            )
            assert app_tab_id is not None, "Failed to locate app tabId"

            # Verify sidePanel default behavior from settings
            panel_behavior = panel_page.evaluate(
                "() => chrome.sidePanel.getPanelBehavior()"
            )
            assert panel_behavior.get("openPanelOnActionClick") is True, panel_behavior
            print("[E2E] Chrome Side Panel default action behavior verified")

            # Open Side Panel UI surface targeting app_tab_id
            sidepanel_url = f"chrome-extension://{ext_id}/sidepanel/index.html?tabId={app_tab_id}"
            panel_page.goto(sidepanel_url, wait_until="domcontentloaded")
            panel_page.wait_for_selector("#saveBtn:not([disabled])", timeout=10000)
            assert panel_page.get_attribute("body", "data-surface") == "sidepanel"

            # 3. Login as Account A -> verify Smart Name Suggestion from JWT & save with tags/pin
            app_page.evaluate("() => window.testApp.login('account_a')")
            panel_page.evaluate("() => window.location.reload()")
            panel_page.wait_for_selector("#saveBtn:not([disabled])", timeout=10000)

            panel_page.click("#saveBtn")
            suggested_val = panel_page.input_value("#formSessionName")
            assert suggested_val == "account_a@muse.ai", f"Expected JWT email suggestion, got {suggested_val}"

            panel_page.fill("#formSessionName", "Account A")
            panel_page.fill("#formSessionTags", "work, meta-ads")
            panel_page.fill("#formSessionNote", "account_a@muse.ai")
            panel_page.check("#formSessionPinned")
            panel_page.click("#formSubmitBtn")
            wait_for_loading_done(panel_page)
            panel_page.wait_for_selector(".session-card", timeout=8000)
            assert "work" in panel_page.locator(".tag-filter-row").inner_text()
            print("[E2E] Smart JWT label suggestion, pin & tags verified")

            # 4. Trigger Clean Slate Session (0 cookie/LS/SS/Cache/IDB leaks, 0 beforeunload leaks)
            panel_page.click("#newSessionBtn")
            panel_page.click("#confirmActionBtn")
            wait_for_loading_done(panel_page)
            app_page.wait_for_load_state("domcontentloaded")
            app_page.wait_for_function("() => Boolean(window.testApp)", timeout=10000)

            clean_state = app_page.evaluate("() => window.testApp.readFullState()")
            assert clean_state["earlyBootUser"] is None, clean_state
            assert clean_state["earlySabotageAtBoot"] is None, clean_state
            assert clean_state["whoami"]["cookies"] == {}, clean_state
            assert clean_state["localStorage"] == {}, clean_state
            assert clean_state["sessionStorage"] == {}, clean_state
            assert clean_state["cacheShell"] is None, clean_state
            assert clean_state["hasIdbDb"] is False, clean_state
            print("[E2E] Clean Slate verified (0 leaks, 0 beforeunload sabotage)")

            # 5. Login as Account B, save Account B, then rotate Account B's token
            app_page.evaluate("() => window.testApp.login('account_b')")
            panel_page.click("#saveBtn")
            panel_page.fill("#formSessionName", "Account B")
            panel_page.fill("#formSessionTags", "client-b")
            panel_page.click("#formSubmitBtn")
            wait_for_loading_done(panel_page)

            app_page.evaluate("() => window.testApp.rotate()")
            rotated_state = app_page.evaluate("() => window.testApp.readFullState()")
            assert rotated_state["whoami"]["cookies"]["sid_http"] == "account_b_v2_rotated"
            assert rotated_state["localStorage"]["auth_token"] == "account_b_tok_v2_rotated"
            print("[E2E] Account B saved and token rotated to v2")

            # 6. Switch back to Account A via card click
            panel_page.locator(".session-card", has_text="Account A").click()
            wait_for_loading_done(panel_page, timeout_ms=15000)
            app_page.wait_for_function(
                "() => window.testApp && window.__EARLY_BOOT_USER === 'account_a'",
                timeout=10000,
            )
            state_a = app_page.evaluate("() => window.testApp.readFullState()")
            assert state_a["earlyBootUser"] == "account_a", state_a
            assert state_a["earlyBootSessionTab"] == "account_a_ss_v1", state_a
            assert state_a["earlySabotageAtBoot"] is None, state_a
            assert state_a["whoami"]["cookies"].get("sid_http") == "account_a_v1", state_a
            assert state_a["idbState"]["createdAtIso"] == "2026-12-01T00:00:00.000Z", state_a
            assert state_a["idbState"]["secretBytes"] == [1, 2, 3, 11], state_a
            assert state_a["idbState"]["byEmailUser"] == "account_a", state_a
            assert state_a["idbState"]["kvSeed"] == [9, 8, 7, 1], state_a
            print("[E2E] Switched to Account A: pre-boot LS/SS, HttpOnly & IDB verified")

            # 7. Capture Dark & Light Tahoe Side Panel screenshots before quick swap!
            if ARTIFACT_DIR.exists():
                panel_page.evaluate("() => document.documentElement.setAttribute('data-theme', 'dark')")
                panel_page.wait_for_timeout(150)
                panel_page.screenshot(path=str(ARTIFACT_DIR / "sidepanel_tahoe_dark.png"))

                panel_page.evaluate("() => document.documentElement.setAttribute('data-theme', 'light')")
                panel_page.wait_for_timeout(150)
                panel_page.screenshot(path=str(ARTIFACT_DIR / "sidepanel_tahoe_light.png"))
                print("[E2E] Captured Tahoe Light & Dark Side Panel screenshots")

            # 8. Test Quick Swap A <-> B button (restores Account B with rotated token via Auto-Save!)
            panel_page.wait_for_selector("#quickSwapBtn:not([disabled])", timeout=5000)
            panel_page.click("#quickSwapBtn")
            wait_for_loading_done(panel_page, timeout_ms=15000)
            app_page.wait_for_function(
                "() => window.testApp && window.__EARLY_BOOT_USER === 'account_b'",
                timeout=10000,
            )
            state_b = app_page.evaluate("() => window.testApp.readFullState()")
            assert state_b["earlyBootToken"] == "account_b_tok_v2_rotated", state_b
            assert state_b["whoami"]["cookies"].get("sid_http") == "account_b_v2_rotated", state_b
            print("[E2E] Quick Swap (A <-> B) + Auto-Save rotated token verified")

            # 9. Test Duplicate + Delete + Undo Trash Recovery
            panel_page.locator(".session-card", has_text="Account B").locator("[data-action='duplicate']").click()
            panel_page.wait_for_selector(".session-card:has-text('Account B (Copy)')", timeout=5000)
            panel_page.locator(".session-card", has_text="Account B (Copy)").locator("[data-action='delete']").click()
            panel_page.wait_for_selector("#toastUndoBtn:not(.hidden)", timeout=5000)
            panel_page.click("#toastUndoBtn")
            panel_page.wait_for_selector(".session-card:has-text('Account B (Copy)')", timeout=5000)
            # Clean up copy
            panel_page.locator(".session-card", has_text="Account B (Copy)").locator("[data-action='delete']").click()
            print("[E2E] Duplicate + Delete + Undo Trash Recovery verified")

            # 10. Test Tools Tab: Live JWT Decoder, Protected Cookie Shield Lock, Netscape Export & Header Paste Import
            panel_page.click(".seg-btn[data-tab='tools']")
            panel_page.wait_for_selector("#liveJwtsList .jwt-card", timeout=8000)
            jwt_text = panel_page.locator("#liveJwtsList").inner_text()
            assert "account_b@muse.ai" in jwt_text, jwt_text

            # Shield Lock js_pref cookie
            shield_btn = panel_page.locator(".cookie-row", has_text="js_pref").locator("button[data-shield-name='js_pref']")
            shield_btn.click()
            panel_page.wait_for_selector(".cookie-row:has-text('js_pref') button.pinned", timeout=5000)

            # Verify Netscape cookies.txt export format via background RPC
            netscape_res = panel_page.evaluate(
                """(tabId) => new Promise((resolve) => {
                    chrome.runtime.sendMessage({ action: 'EXPORT_COOKIES_FORMAT', tabId, format: 'netscape' }, resolve);
                })""",
                app_tab_id,
            )
            assert netscape_res["success"] is True and "# Netscape HTTP Cookie File" in netscape_res["data"]["content"], netscape_res

            # Clean Slate now -> sid_http MUST be wiped, while shielded js_pref MUST survive!
            panel_page.click(".seg-btn[data-tab='site']")
            panel_page.click("#newSessionBtn")
            panel_page.click("#confirmActionBtn")
            wait_for_loading_done(panel_page)
            app_page.wait_for_function("() => Boolean(window.testApp)", timeout=10000)
            shield_state = app_page.evaluate("() => window.testApp.readFullState()")
            assert "sid_http" not in shield_state["whoami"]["cookies"], shield_state
            assert shield_state["whoami"]["cookies"].get("js_pref") == "account_b_pref", (
                f"Protected cookie js_pref should have survived Clean Slate! Got {shield_state['whoami']}"
            )
            print("[E2E] Tools Tab (JWT Decoder, Netscape Export, Shield Lock) verified")

            # Test Header Paste Import in Tools tab
            panel_page.click(".seg-btn[data-tab='tools']")
            panel_page.fill("#rawCookieImportInput", "imported_c=hello_tahoe; theme_pref=glass")
            panel_page.click("#rawCookieImportBtn")
            wait_for_loading_done(panel_page)
            app_page.wait_for_function("() => Boolean(window.testApp)", timeout=10000)
            imported_state = app_page.evaluate("() => window.testApp.readFullState()")
            assert imported_state["whoami"]["cookies"].get("imported_c") == "hello_tahoe", imported_state
            print("[E2E] Raw Cookie Header Paste-Import verified")

            # 11. Test All Sites Vault Tab
            panel_page.click(".seg-btn[data-tab='all']")
            panel_page.wait_for_selector("#allSitesList .vault-session-row", timeout=5000)
            vault_text = panel_page.locator("#allSitesList").inner_text()
            assert "Account A" in vault_text and "Account B" in vault_text, vault_text
            print("[E2E] All-Sites Vault verified")

            # 12. Verify Popup HTML surface also loads cleanly & supports openMode switch
            popup_surface = context.new_page()
            popup_surface.on("pageerror", lambda err: ui_errors.append(str(err)))
            popup_surface.goto(
                f"chrome-extension://{ext_id}/popup/index.html?tabId={app_tab_id}",
                wait_until="domcontentloaded",
            )
            popup_surface.wait_for_selector("#dockSidebarBtn", timeout=5000)
            assert popup_surface.get_attribute("body", "data-surface") == "popup"
            assert popup_surface.locator("#dockSidebarBtn").is_visible() is True
            popup_surface.close()
            print("[E2E] Popup HTML fallback surface verified")

            # 13. Test Cross-Domain Site Group + Sibling Tab Parking (muse.localhost + meta.localhost)
            muse_url = f"http://muse.localhost:{port}/"
            meta_url = f"http://meta.localhost:{port}/"
            group_res = panel_page.evaluate(
                """() => new Promise((resolve) => {
                    chrome.runtime.sendMessage({
                        action: 'SAVE_SITE_GROUP',
                        group: {
                            id: 'e2e-localhost-sso',
                            name: 'Localhost SSO Group',
                            domains: ['muse.localhost', 'meta.localhost'],
                            enabled: true
                        }
                    }, resolve);
                })"""
            )
            assert group_res["success"] is True, group_res

            muse_page = context.new_page()
            muse_page.on("pageerror", lambda err: app_errors.append(str(err)))
            muse_page.goto(muse_url, wait_until="domcontentloaded")
            muse_page.evaluate("() => window.testApp.login('sso_user_1')")

            meta_page = context.new_page()
            meta_page.on("pageerror", lambda err: app_errors.append(str(err)))
            meta_page.goto(meta_url, wait_until="domcontentloaded")
            meta_page.evaluate("() => window.testApp.login('sso_user_1')")

            muse_tab_id = panel_page.evaluate(
                """async (targetUrl) => {
                    const tabs = await chrome.tabs.query({});
                    const match = tabs.find(t => t.url && t.url.startsWith(targetUrl));
                    return match ? match.id : null;
                }""",
                muse_url,
            )
            panel_page.goto(
                f"chrome-extension://{ext_id}/sidepanel/index.html?tabId={muse_tab_id}",
                wait_until="domcontentloaded",
            )
            panel_page.wait_for_selector("#saveBtn:not([disabled])", timeout=10000)
            assert "Localhost SSO Group" in panel_page.locator("#siteTitle").inner_text()
            assert "Tabs 2" in panel_page.locator("#chipTabs").inner_text()

            panel_page.click("#saveBtn")
            panel_page.fill("#formSessionName", "SSO User 1")
            panel_page.click("#formSubmitBtn")
            wait_for_loading_done(panel_page)

            muse_page.evaluate("() => window.testApp.login('sso_user_2')")
            meta_page.evaluate("() => window.testApp.login('sso_user_2')")

            panel_page.locator(".session-card", has_text="SSO User 1").click()
            wait_for_loading_done(panel_page, timeout_ms=15000)
            muse_page.wait_for_function(
                "() => window.testApp && window.__EARLY_BOOT_USER === 'sso_user_1'",
                timeout=10000,
            )
            meta_page.wait_for_function(
                "() => window.testApp && window.__EARLY_BOOT_USER === 'sso_user_1'",
                timeout=10000,
            )
            muse_restored = muse_page.evaluate("() => window.testApp.readFullState()")
            meta_restored = meta_page.evaluate("() => window.testApp.readFullState()")
            assert muse_restored["whoami"]["cookies"].get("sid_http") == "sso_user_1_v1"
            assert meta_restored["whoami"]["cookies"].get("sid_http") == "sso_user_1_v1"
            assert muse_restored["earlySabotageAtBoot"] is None
            assert meta_restored["earlySabotageAtBoot"] is None
            print("[E2E] Cross-Domain Site Group + Sibling Tab Parking verified")

            # 14. Test AES-256-GCM Encrypted Export & Legacy v1.2.0 Import
            enc_export = panel_page.evaluate(
                """() => new Promise((resolve) => {
                    chrome.runtime.sendMessage({
                        action: 'EXPORT_SESSIONS',
                        option: 'all',
                        passphrase: 'e2e-strong-password'
                    }, resolve);
                })"""
            )
            assert enc_export["success"] is True and enc_export["data"]["encrypted"] is True
            enc_json = enc_export["data"]["content"]

            right_pw = panel_page.evaluate(
                """(jsonText) => new Promise((resolve) => {
                    chrome.runtime.sendMessage({
                        action: 'IMPORT_SESSIONS',
                        jsonText,
                        passphrase: 'e2e-strong-password'
                    }, resolve);
                })""",
                enc_json,
            )
            assert right_pw["success"] is True and right_pw["data"]["importedCount"] >= 2

            legacy_v1 = json.dumps(
                {
                    "version": "1.0",
                    "sessions": [
                        {
                            "id": "old-muse-1",
                            "domain": "muse.ai",
                            "name": "Legacy Muse",
                            "order": 1,
                            "cookies": [],
                            "localStorage": {"legacy": "1"},
                            "sessionStorage": {},
                        }
                    ],
                }
            )
            leg_res = panel_page.evaluate(
                """(jsonText) => new Promise((resolve) => {
                    chrome.runtime.sendMessage({ action: 'IMPORT_SESSIONS', jsonText }, resolve);
                })""",
                legacy_v1,
            )
            assert leg_res["success"] is True and leg_res["data"]["importedCount"] == 1
            print("[E2E] AES-256-GCM backup & legacy v1.2.0 import verified")

            # 15. Verify OTA Update Checker Preferences UI & RPCs
            panel_page.click("#settingsBtn")
            panel_page.wait_for_selector("#settingsModal.show", timeout=5000)
            assert panel_page.is_checked("#setAutoCheckUpdates") is True
            assert panel_page.input_value("#setUpdateRepo") == "kaylaradf/session-switcher-pro"
            panel_page.click("#settingsModal .sheet-close")

            update_res = panel_page.evaluate(
                """() => new Promise((resolve) => {
                    chrome.runtime.sendMessage({ action: 'CHECK_FOR_UPDATES' }, resolve);
                })"""
            )
            assert update_res["success"] is True, update_res
            assert update_res["data"]["currentVersion"] == "2.3.0", update_res
            assert update_res["data"]["repo"] == "kaylaradf/session-switcher-pro", update_res
            print("[E2E] OTA Update Checker UI & RPC verified")

            # 16. Verify Side-by-Side Private Window button & Incognito permission guide sheet
            panel_page.click(".seg-btn[data-tab='site']")
            priv_btn = panel_page.locator("button[data-action='private']").first
            priv_btn.wait_for(state="visible", timeout=5000)
            priv_btn.click()
            # In default unpacked Playwright profile, Allow in Incognito is OFF -> guide modal should open cleanly
            panel_page.wait_for_selector("#incognitoGuideModal.show", timeout=5000)
            assert panel_page.locator("#incognitoOpenSettingsBtn").is_visible()
            panel_page.click("#incognitoGuideModal .sheet-close")
            print("[E2E] Side-by-Side Private Window launcher & Incognito guide modal verified")

            assert not app_errors, f"Uncaught app errors: {app_errors}"
            assert not ui_errors, f"Uncaught UI errors: {ui_errors}"
            print("[E2E] ALL v2.3.0 REAL CHROMIUM E2E TESTS PASSED!")
        finally:
            context.close()
            server.shutdown()


if __name__ == "__main__":
    main()

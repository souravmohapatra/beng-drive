"""Real-browser regression scenario for tickets 07 and 08.

Start the fixture first (after `npm run build`):

    node test/fixtures/owner-browser-fixture.mjs

Then run with the printed URLs:

    ADMIN_URL=https://127.0.0.1:<admin-port> GUEST_URL=https://127.0.0.1:<guest-port> \
      python3 test/fixtures/owner-browser-scenario.py

The fixture's self-signed certificate is accepted only inside this disposable context.
The scenario asserts on visible rows plus the fixture request log; it never guesses at
React internals.
"""
import os
import re
import sys
import time

from playwright.sync_api import expect, sync_playwright

ADMIN = os.environ.get("ADMIN_URL", "")
GUEST = os.environ.get("GUEST_URL", "")
if not ADMIN or not GUEST:
    sys.exit("ADMIN_URL and GUEST_URL are required")

TITLES = ".collection-list > li h2"


def control(page, body):
    return page.evaluate(
        """async body => {
            const response = await fetch('/__fixture/config', {
                method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body),
            });
            if (!response.ok) throw new Error('control failed');
            return response.json();
        }""",
        body,
    )


def fixture_state(page):
    return page.evaluate("async () => await (await fetch('/__fixture/state')).json()")


def cursor_requests(state):
    return [entry for entry in state["requests"] if entry["kind"] == "admin" and entry["cursor"]]


def titles(page):
    return page.locator(TITLES).all_inner_texts()


def wait_for_count(page, count):
    expect(page.locator(TITLES)).to_have_count(count, timeout=10000)


def unique(values):
    return len(values) == len(set(values))


def open_owner(context, errors):
    page = context.new_page()
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(ADMIN + "/", wait_until="domcontentloaded")
    expect(page.get_by_role("heading", name="Collections", exact=True)).to_be_visible(timeout=15000)
    wait_for_count(page, 100)
    return page


def main():
    errors = []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        context = browser.new_context(ignore_https_errors=True, viewport={"width": 1280, "height": 900})
        page_a = open_owner(context, errors)
        page_b = open_owner(context, errors)

        # Ticket 07: two tabs read the same session and receive the same stable token.
        session_a = page_a.evaluate("async () => await (await fetch('/api/admin/session')).json()")
        session_b = page_b.evaluate("async () => await (await fetch('/api/admin/session')).json()")
        assert session_a["csrfToken"] == session_b["csrfToken"], "session reads rotated the owner token"

        stamp = int(time.time() * 1000)
        title_a = f"Browser tab A {stamp}"
        title_b = f"Browser tab B {stamp}"

        # Ticket 07: overlapping create mutations from both tabs both succeed.
        page_a.get_by_role("button", name="New collection").click()
        page_b.get_by_role("button", name="New collection").click()
        page_a.locator("#title").fill(title_a)
        page_b.locator("#title").fill(title_b)
        page_a.get_by_role("button", name="Create collection").click()
        page_b.get_by_role("button", name="Create collection").click()
        expect(page_a.get_by_role("heading", name="Your new key — shown once")).to_be_visible(timeout=10000)
        expect(page_b.get_by_role("heading", name="Your new key — shown once")).to_be_visible(timeout=10000)
        expect(page_a.locator("#issued-key")).to_have_value(re.compile(r"^[A-Za-z0-9_-]{43}$"))
        expect(page_b.locator("#issued-key")).to_have_value(re.compile(r"^[A-Za-z0-9_-]{43}$"))
        page_a.get_by_role("button", name="Back to collections").click()
        page_b.get_by_role("button", name="Back to collections").click()

        # Ticket 07: edit and intake stay on the real session/mutation path.
        page_a.locator(".collection-list > li", has=page_a.get_by_role("heading", name=title_a, exact=True)) \
            .get_by_role("button", name="Open collection").click()
        page_a.get_by_role("button", name="Edit collection").click()
        page_a.locator("#title").fill(title_a + " edited")
        page_a.get_by_role("button", name="Save changes").click()
        expect(page_a.get_by_role("heading", name=title_a + " edited", exact=True)).to_be_visible(timeout=10000)
        page_a.get_by_role("button", name="Back to collections").click()

        page_b.locator("#intake-until").fill("2030-01-01T12:00")
        page_b.get_by_role("button", name="Update closing time").click()
        expect(page_b.get_by_text("Upload window opened.", exact=False)).to_be_visible(timeout=10000)
        page_a.get_by_role("button", name="Refresh window status").click()
        expect(page_a.locator(".collection-list")).to_contain_text(title_a + " edited")
        expect(page_a.locator(".collection-list")).to_contain_text(title_b)

        # Ticket 07: a lost creation reply is reported, never replayed, and the server row stays single.
        title_c = f"Ambiguous creation {stamp}"
        control(page_a, {"loseCreateReply": True})
        page_a.get_by_role("button", name="New collection").click()
        page_a.locator("#title").fill(title_c)
        page_a.get_by_role("button", name="Create collection").click()
        expect(page_a.get_by_role("alert")).to_be_visible(timeout=10000)
        page_a.get_by_role("button", name="Go back").click()
        page_a.get_by_role("button", name="Refresh window status").click()
        expect(page_a.locator(".collection-list > li", has_text=title_c)).to_have_count(1)

        # Ticket 08: a delayed page activated twice yields one request and unique rows.
        control(page_a, {"delayPagesMs": 1500})
        page_a.evaluate(
            """() => {
                const button = [...document.querySelectorAll('button')]
                    .find(node => node.textContent.trim() === 'More collections');
                if (!button) throw new Error('More collections missing');
                button.click();
                button.click();
            }"""
        )
        expect(page_a.get_by_text("Loading more collections…", exact=True)).to_be_visible(timeout=5000)
        wait_for_count(page_a, 200)
        assert unique(titles(page_a)), "a duplicate collection row was rendered"
        state = fixture_state(page_a)
        assert len(cursor_requests(state)) == 1, "double activation sent more than one cursor request"

        # Ticket 08: a delayed page overlapping a refresh is dropped after the refresh.
        control(page_a, {"delayPagesMs": 2500})
        page_a.get_by_role("button", name="More collections").click()
        expect(page_a.get_by_text("Loading more collections…", exact=True)).to_be_visible(timeout=5000)
        page_a.get_by_role("button", name="Refresh window status").click()
        wait_for_count(page_a, 100)
        page_a.wait_for_timeout(3200)
        wait_for_count(page_a, 100)
        assert unique(titles(page_a)), "stale page appended duplicate rows"

        # Ticket 08: a failed page explains itself, keeps focusable retry, and retries the same cursor.
        control(page_a, {"failPage": True})
        page_a.get_by_role("button", name="More collections").click()
        expect(page_a.get_by_role("alert")).to_be_visible(timeout=10000)
        retry = page_a.get_by_role("button", name="Try loading more collections again")
        expect(retry).to_be_visible()
        retry.focus()
        page_a.keyboard.press("Enter")
        wait_for_count(page_a, 200)
        assert unique(titles(page_a)), "retried page duplicated a collection row"

        # Ticket 08: keyboard activation of the next page keeps the cursor advancing.
        control(page_a, {"delayPagesMs": 0})
        page_a.get_by_role("button", name="More collections").focus()
        page_a.keyboard.press("Enter")
        wait_for_count(page_a, 234)
        assert unique(titles(page_a)), "final page duplicated a collection row"

        assert not errors, f"page errors: {errors}"
        browser.close()
    print("BROWSER_SCENARIO_PASS collections=234 unique=true stale-drop=true retry=true keyboard=true session-stable=true no-replay=true")


if __name__ == "__main__":
    main()

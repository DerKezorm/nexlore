"""What the review before 1.0.0 found (PG numbers in the project's notes), each as a test that failed before."""

from __future__ import annotations

import io
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient

from app.db import SessionLocal
from app.main import app
from app.models import Account
from app.services import index

from .conftest import join, make_account, sign_in
from .test_mcp import World, call, failure, world  # noqa: F401  (the fixture is used by name)
from .test_shares import share, site, token_of  # noqa: F401

# --- O3: hard input answers without a server error ------------------------------------------------------------------


def test_json_nested_deeper_than_the_stack_is_a_parse_error_at_mcp(world: World) -> None:  # noqa: F811
    token = world.key()
    deep = b"[" * 200_000 + b"]" * 200_000
    answer = TestClient(app).post("/api/mcp", content=deep, headers={"Authorization": f"Bearer {token}"})
    assert answer.status_code == 400
    assert answer.json()["error"]["code"] == -32700


def test_a_body_that_is_not_json_answers_with_a_code(client: TestClient, account: Account) -> None:
    # Broken JSON is FastAPI's 422 with a code already; JSON nested too deep for the parser is its bare 400.
    broken = client.post("/api/notes", content=b"{nope", headers={"Content-Type": "application/json"})
    deep = client.post("/api/notes", content=b"[" * 200_000 + b"]" * 200_000,
                       headers={"Content-Type": "application/json"})
    for answer in (broken, deep):
        assert answer.status_code in (400, 422)
        assert answer.json()["detail"]["code"] == "invalid_input"


def test_control_characters_in_a_title_never_reach_the_file(client: TestClient, account: Account, vault: Path) -> None:
    (vault / "S").mkdir()
    index.scan()
    made = client.post("/api/notes", json={"folder": "S", "title": "a\x00b\x1fc\x7fd"})
    assert made.status_code == 201, made.text
    data = (vault / made.json()["path"]).read_bytes()
    assert not any(byte < 0x20 and byte not in (0x0A, 0x0D, 0x09) or byte == 0x7F for byte in data), data


def test_a_month_that_does_not_exist_is_refused_not_a_server_error(client: TestClient, account: Account) -> None:
    assert client.get("/api/calendar", params={"month": "2026-13", "today": "2026-09-30"}).status_code == 422
    assert client.get("/api/calendar", params={"month": "2026-00", "today": "2026-09-30"}).status_code == 422
    assert client.get("/api/calendar", params={"month": "2026-09", "today": "2026-13-45"}).status_code < 500
    assert client.get("/api/calendar", params={"month": "2026-12", "today": "2026-09-30"}).status_code == 200


def test_an_empty_title_at_mcp_says_it_is_empty(world: World) -> None:  # noqa: F811
    token = world.key("write")
    said = failure(call(token, "create_note", folder="Garden", title="   ", content="x"))
    assert "empty" in said and "255" not in said


# --- O5: brakes, passwords, bolts ---------------------------------------------------------------------------------


def _sender(address: str) -> TestClient:
    return TestClient(app, base_url="http://testserver", client=(address, 50000),
                      headers={"X-Nexlore-Client": "tab-stranger"})


def test_one_guesser_does_not_lock_the_other_readers_of_a_page_out(site: TestClient) -> None:  # noqa: F811
    token = token_of(share(site, "Garden/Public", password="rose garden key"))
    guesser, reader = _sender("198.51.100.7"), _sender("198.51.100.8")
    codes = [guesser.post(f"/api/public/{token}/unlock", json={"password": "guess"}).status_code for _ in range(8)]
    assert 429 in codes
    assert reader.post(f"/api/public/{token}/unlock", json={"password": "rose garden key"}).status_code == 204


def test_many_senders_together_still_meet_the_brake(site: TestClient) -> None:  # noqa: F811
    token = token_of(share(site, "Garden/Public", password="rose garden key"))
    for n in range(40):
        _sender(f"198.51.100.{n + 10}").post(f"/api/public/{token}/unlock", json={"password": "guess"})
    late = _sender("198.51.100.200").post(f"/api/public/{token}/unlock", json={"password": "rose garden key"})
    assert late.status_code == 429


def test_a_public_page_needs_a_real_password(site: TestClient) -> None:  # noqa: F811
    for weak in ("x", "abc1234", "          "):
        made = site.post("/api/shares", json={"path": "Garden/Public", "password": weak})
        assert made.status_code == 422, weak
        assert made.json()["detail"]["code"] == "share_password_short"
    assert site.post("/api/shares", json={"path": "Garden/Public", "password": "rose garden"}).status_code == 201
    assert site.post("/api/shares", json={"path": "Garden/Public"}).status_code == 201


def test_password_sign_in_stays_on_until_there_is_a_provider(client: TestClient, account: Account) -> None:
    from app.services.oidc_store import SqlStore
    from app.vendor.nexoidc import ProviderValues

    refused = client.put("/api/settings", json={"password_login": False})
    assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "provider_first")
    values = ProviderValues(slug="sso", label="SSO", issuer="https://id.example.com", client_id="nexlore",
                            client_secret="", scopes="openid", enabled=False, auto_create=False,
                            trusts_second_factor=True, managed="", position=0)
    with SessionLocal() as db:
        store = SqlStore(db)
        entry = store.insert_provider(values)
        store.commit()
    # A provider that is switched off lets nobody in either.
    refused = client.put("/api/settings", json={"password_login": False})
    assert (refused.status_code, refused.json()["detail"]["code"]) == (409, "provider_first")
    with SessionLocal() as db:
        store = SqlStore(db)
        store.update_provider(entry.id, ProviderValues(**{**values.__dict__, "enabled": True}))
        store.commit()
    assert client.put("/api/settings", json={"password_login": False}).status_code == 200


# --- O1: an account joins only when it says yes; what the operator does is seen -------------------------------------


def _person(name: str) -> tuple[TestClient, Account]:
    row = make_account(name)
    person = TestClient(app, base_url="http://testserver", headers={"X-Nexlore-Client": f"tab-{name:0<8}"})
    sign_in(person, row)
    return person, row


def _spaces(person: TestClient) -> list[str]:
    return [space["name"] for space in person.get("/api/spaces").json()]


def test_naming_an_account_shares_the_space_and_it_may_leave_from_the_notice(client: TestClient,
                                                                             account: Account) -> None:
    """Since 1.20.0 (the shared module teilen) a name shares at once, as in every nex app; the person finds the notice
    under "New" with "Leave". Until 1.19.0 it only invited (202) and the person accepted."""
    anna, _ = _person("anna")
    bob, _ = _person("bob")
    assert anna.post("/api/spaces", json={"name": "Garden"}).status_code == 201
    shared = anna.put("/api/spaces/Garden/members/bob", json={"role": "write"})
    assert shared.status_code == 200 and shared.json() == {"name": "bob", "role": "edit"}
    assert "Garden" in _spaces(bob)
    assert [row["name"] for row in anna.get("/api/spaces/Garden/members").json()["members"]] == ["anna", "bob"]
    [notice] = bob.get("/api/notices").json()
    assert (notice["kind"], notice["space"], notice["role"], notice["actor"]) == ("shared", "Garden", "edit", "anna")
    assert anna.post(f"/api/notices/{notice['id']}/leave").status_code == 404  # not anna's to answer
    assert bob.post(f"/api/notices/{notice['id']}/leave").json() == {"space": "Garden"}
    assert "Garden" not in _spaces(bob)
    assert bob.get("/api/notices").json() == []
    assert bob.post(f"/api/notices/{notice['id']}/leave").status_code == 404


def test_a_shared_notice_seen_keeps_the_space(client: TestClient, account: Account) -> None:
    anna, _ = _person("anna")
    bob, _ = _person("bob")
    anna.post("/api/spaces", json={"name": "Garden"})
    anna.put("/api/spaces/Garden/members/bob", json={"role": "read"})
    [notice] = bob.get("/api/notices").json()
    assert bob.post(f"/api/notices/{notice['id']}/decline").status_code == 204
    assert "Garden" in _spaces(bob) and bob.get("/api/notices").json() == []
    # Taken back before it was seen: the notice goes with the share.
    _person("carl")
    anna.put("/api/spaces/Garden/members/carl", json={"role": "read"})
    with SessionLocal() as db:
        carl_id = db.query(Account).filter_by(name="carl").one().id
    assert anna.delete("/api/spaces/Garden/members/carl").status_code == 204
    with SessionLocal() as db:
        from app.models import SpaceNotice

        assert db.query(SpaceNotice).filter_by(account_id=carl_id, done_at=None).count() == 0


def test_an_invitation_of_before_is_still_answered(client: TestClient, account: Account) -> None:
    """An invitation by name of 1.19.0, still open after the update, is accepted or declined as before."""
    from app.models import Space
    from app.services import notices

    anna, anna_row = _person("anna")
    bob, bob_row = _person("bob")
    carl, carl_row = _person("carl")
    anna.post("/api/spaces", json={"name": "Garden"})
    with SessionLocal() as db:
        space = db.query(Space).filter_by(folder="Garden").one()
        notices.invite(db, space, db.get(Account, bob_row.id), "write", db.get(Account, anna_row.id))
        notices.invite(db, space, db.get(Account, carl_row.id), "read", db.get(Account, anna_row.id))
        db.commit()
    from app.db import engine as db_engine
    from app.db import rename_rights

    rename_rights(db_engine)
    [invite] = bob.get("/api/notices").json()
    assert (invite["kind"], invite["role"]) == ("invite", "edit")
    assert bob.post(f"/api/notices/{invite['id']}/accept").json() == {"space": "Garden"}
    members = {row["name"]: row["role"] for row in anna.get("/api/spaces/Garden/members").json()["members"]}
    assert members == {"anna": "manage", "bob": "edit"}
    [declined] = carl.get("/api/notices").json()
    assert carl.post(f"/api/notices/{declined['id']}/decline").status_code == 204
    assert "Garden" not in _spaces(carl)


def test_naming_an_unknown_account_says_so(client: TestClient, account: Account) -> None:
    """Every account of the server is offered in the dialog (the shared module teilen), so a name is no secret any
    more: an unknown one is 404, a known one is shared with, the operator too."""
    anna, _ = _person("anna")
    _person("bob")
    anna.post("/api/spaces", json={"name": "Garden"})
    unknown = anna.put("/api/spaces/Garden/members/nobody", json={"role": "read"})
    assert (unknown.status_code, unknown.json()["detail"]["code"]) == (404, "no_such_account")
    assert anna.put("/api/spaces/Garden/members/tester", json={"role": "read"}).status_code == 200
    removed = [anna.delete(f"/api/spaces/Garden/members/{name}") for name in ("bob", "nobody")]
    assert [(answer.status_code, answer.json()["detail"]["code"]) for answer in removed] == [(404, "not_a_member")] * 2


def test_what_the_operator_does_in_a_space_of_others_is_told(client: TestClient, account: Account) -> None:
    anna, _ = _person("anna")
    carl, _ = _person("carl")
    anna.post("/api/spaces", json={"name": "Garden"})
    # The operator puts carl in: allowed, and both anna and carl are told.
    assert client.put("/api/spaces/Garden/members/carl", json={"role": "read"}).status_code == 200
    assert "Garden" in _spaces(carl)
    told = [(row["kind"], row["subject"], row["actor"]) for row in anna.get("/api/notices").json()]
    assert told == [("operator_added", "carl", "tester")]
    assert [row["kind"] for row in carl.get("/api/notices").json()] == ["operator_added"]
    client.put("/api/spaces/Garden/members/carl", json={"role": "write"})
    assert anna.get("/api/notices").json()[0]["kind"] == "operator_role"
    # Taking the members out makes the space the operator's: the ones taken out are told.
    assert client.delete("/api/spaces/Garden/members/carl").status_code == 204
    assert client.delete("/api/spaces/Garden/members/anna").status_code == 204
    assert "operator_removed" in [row["kind"] for row in anna.get("/api/notices").json()]
    seen = anna.get("/api/notices").json()[0]["id"]
    assert anna.post(f"/api/notices/{seen}/decline").status_code == 204
    assert seen not in [row["id"] for row in anna.get("/api/notices").json()]


def test_the_operator_who_invites_into_its_own_space_stays_in_it(client: TestClient, account: Account, vault: Path) -> None:
    (vault / "Disk").mkdir()
    index.scan()
    bob, _ = _person("bob")
    assert client.put("/api/spaces/Disk/members/bob", json={"role": "write"}).status_code == 200
    assert "Disk" in _spaces(bob)
    members = {row["name"]: row["role"] for row in client.get("/api/spaces/Disk/members").json()["members"]}
    assert members == {"tester": "manage", "bob": "edit"}



# --- P: the file stays Obsidian's --------------------------------------------------------------------------------------


def test_checkboxes_are_not_counted_as_queries_of_the_tasks_plugin(client: TestClient, account: Account, vault: Path) -> None:
    (vault / "Moved").mkdir()
    (vault / "Moved" / "List.md").write_bytes(b"- [ ] one\n- [x] two\n")
    (vault / "Moved" / "Query.md").write_bytes(b"```tasks\nnot done\n```\n")
    index.scan()
    report = client.get("/api/spaces/Moved/report").json()
    queries = report["plugins"].get("Tasks plugin queries")
    assert queries is not None and queries["count"] == 1 and queries["examples"] == ["Moved/Query.md"]


def test_what_a_mac_adds_to_a_zip_stays_out(client: TestClient, account: Account, vault: Path) -> None:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("Vault/Note.md", "# Note\n")
        archive.writestr("Vault/.DS_Store", b"\x00\x01")
        archive.writestr("Vault/._Note.md", b"\x00\x05")
        archive.writestr("__MACOSX/Vault/._Note.md", b"\x00\x05")
    made = client.post("/api/import", data={"name": "FromMac"}, files={"file": ("vault.zip", buffer.getvalue(), "application/zip")})
    assert made.status_code in (200, 201), made.text
    on_disk = sorted(item.relative_to(vault / "FromMac").as_posix() for item in (vault / "FromMac").rglob("*"))
    assert on_disk == ["Note.md"]


def test_a_manager_takes_obsidian_s_settings_along_a_reader_does_not(client: TestClient, account: Account) -> None:
    anna, _ = _person("anna")
    bob, _ = _person("bob")
    anna.post("/api/spaces", json={"name": "Garden"})
    anna.post("/api/notes", json={"folder": "Garden", "title": "Beds"})
    (index_root() / "Garden" / ".obsidian" / "plugins" / "sync").mkdir(parents=True)
    (index_root() / "Garden" / ".obsidian" / "app.json").write_bytes(b"{}")
    (index_root() / "Garden" / ".obsidian" / "plugins" / "sync" / "data.json").write_bytes(b'{"token": "x"}')
    join(anna, "Garden", "bob", "read")

    def names(person: TestClient) -> list[str]:
        answer = person.get("/api/spaces/Garden/zip")
        assert answer.status_code == 200, answer.text
        with zipfile.ZipFile(io.BytesIO(answer.content)) as archive:
            return sorted(archive.namelist())

    assert names(anna) == ["Garden/.obsidian/app.json", "Garden/.obsidian/plugins/sync/data.json", "Garden/Beds.md"]
    assert names(bob) == ["Garden/Beds.md"]


def index_root() -> Path:
    from app.services import paths

    return paths.vault_root()



# --- R: links, daily notes, tasks --------------------------------------------------------------------------------

TODAY = "2026-09-30"


def _tasks(client: TestClient, **query: str) -> dict:
    answer = client.get("/api/tasks", params={"today": TODAY, "status": "all", **query})
    assert answer.status_code == 200, answer.text
    return answer.json()


def _garden(vault: Path, files: dict[str, bytes]) -> None:
    for rel, data in files.items():
        target = vault / "Garden" / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    index.scan()


def test_tasks_of_templates_and_empty_lines_are_not_tasks(client: TestClient, account: Account, vault: Path) -> None:
    _garden(vault, {
        "Templates/Meeting.md": b"- [ ] \n- [ ] Erledigen {{date}}\n",
        "Plan.md": b"- [ ] echt\n- [ ] \n",
    })
    assert [item["text"] for item in _tasks(client)["items"]] == ["echt"]


def test_task_words_fold_umlauts_and_a_tag_takes_its_subtags(client: TestClient, account: Account, vault: Path) -> None:
    _garden(vault, {"Plan.md": "- [ ] Über den Fluss #projekt/alpha\n- [ ] anderes #projektil\n".encode()})
    assert [item["text"] for item in _tasks(client, q="über")["items"]] == ["Über den Fluss #projekt/alpha"]
    assert [item["text"] for item in _tasks(client, q="ÜBER")["items"]] == ["Über den Fluss #projekt/alpha"]
    assert [item["text"] for item in _tasks(client, tag="projekt")["items"]] == ["Über den Fluss #projekt/alpha"]


def test_cancelled_tasks_are_a_group_of_their_own_and_lose_their_date_when_opened(
    client: TestClient, account: Account, vault: Path
) -> None:
    _garden(vault, {"Plan.md": "- [-] weg ❌ 2026-09-28\n- [x] fertig ✅ 2026-09-29\n- [ ] offen\n".encode()})
    counts = _tasks(client)["counts"]
    assert (counts["open"], counts["done"], counts["cancelled"]) == (1, 1, 1)
    assert [item["text"] for item in _tasks(client, status="cancelled")["items"]] == ["weg"]
    assert [item["text"] for item in _tasks(client, status="done")["items"]] == ["fertig"]
    opened = client.post("/api/tasks/toggle", json={"path": "Garden/Plan.md", "line": 1, "raw": "- [-] weg ❌ 2026-09-28",
                                                    "done": False, "today": TODAY})
    assert opened.status_code == 200, opened.text
    assert (vault / "Garden" / "Plan.md").read_bytes().decode().splitlines()[0] == "- [ ] weg"


def test_a_repetition_nexlore_does_not_read_says_so(client: TestClient, account: Account, vault: Path) -> None:
    line = "- [ ] Müll 🔁 every 3rd tuesday 📅 2026-09-30"
    _garden(vault, {"Plan.md": (line + "\n").encode()})
    done = client.post("/api/tasks/toggle", json={"path": "Garden/Plan.md", "line": 1, "raw": line, "done": True, "today": TODAY})
    assert done.status_code == 200 and done.json()["recurrence_unknown"] is True
    _garden(vault, {"Weekly.md": "- [ ] Gießen 🔁 every week 📅 2026-09-30\n".encode()})
    weekly = client.post("/api/tasks/toggle", json={"path": "Garden/Weekly.md", "line": 1,
                                                    "raw": "- [ ] Gießen 🔁 every week 📅 2026-09-30", "done": True, "today": TODAY})
    assert weekly.json()["recurrence_unknown"] is False and weekly.json()["added"]


def test_a_task_in_a_file_that_is_not_utf8_is_not_ticked(client: TestClient, account: Account, vault: Path) -> None:
    _garden(vault, {"Latin.md": "- [ ] Käse\n".encode("latin-1")})
    answer = client.post("/api/tasks/toggle", json={"path": "Garden/Latin.md", "line": 1, "raw": "- [ ] Käse", "done": True, "today": TODAY})
    assert answer.status_code == 409
    assert (vault / "Garden" / "Latin.md").read_bytes() == "- [ ] Käse\n".encode("latin-1")
    assert not [item for item in (vault / "Garden").iterdir() if "conflict" in item.name]


def test_a_daily_note_is_made_empty_when_its_template_is_gone(client: TestClient, account: Account, vault: Path) -> None:
    _garden(vault, {"Plan.md": b"x\n"})
    assert client.put("/api/spaces/Garden/options", json={"daily_template": "Templates/Gone.md"}).status_code == 200
    made = client.post("/api/daily", json={"space": "Garden", "date": "2026-11-15"})
    assert made.status_code == 200, made.text
    assert made.json()["created"] is True and made.json()["template_missing"] is True


def test_templates_take_the_reader_s_time(client: TestClient, account: Account, vault: Path) -> None:
    _garden(vault, {"Templates/Stamp.md": b"Datum {{date}} Zeit {{time}}\n"})
    made = client.post("/api/notes", json={"folder": "Garden", "title": "Now", "template": "Garden/Templates/Stamp.md",
                                           "now": "2026-10-01T06:50:00+13:00"})
    assert made.status_code == 201, made.text
    text = (vault / made.json()["path"]).read_text(encoding="utf-8")
    assert "Datum 2026-10-01" in text and "Zeit 06:50" in text


def test_sorting_puts_umlauts_with_their_letter() -> None:
    from app.db import sort_key

    assert sorted(["Zodiac", "Ärger im Paradies", "Apfel", "Öl", "Ofen"], key=sort_key) == [
        "Apfel", "Ärger im Paradies", "Ofen", "Öl", "Zodiac"]


def test_a_folder_that_is_there_already_is_fine_when_asked_so(client: TestClient, account: Account, vault: Path) -> None:
    """P5.25: saving a template made the templates folder each time, a 409 in the console when it was there."""
    (vault / "Lab" / "Templates").mkdir(parents=True)
    (vault / "Lab" / "Plain.md").write_text("x", encoding="utf-8")
    index.scan()
    assert client.post("/api/folders", json={"parent": "Lab", "name": "Templates"}).status_code == 409
    answer = client.post("/api/folders", json={"parent": "Lab", "name": "Templates", "existing_ok": True})
    assert answer.status_code == 201
    assert answer.json() == {"path": "Lab/Templates"}
    # A file of that name stays in the way.
    assert client.post("/api/folders", json={"parent": "Lab", "name": "Plain.md", "existing_ok": True}).status_code == 409


def test_the_main_space_is_one_more_choice_of_the_account(client: TestClient, account: Account) -> None:
    """P5.19: "Today" and quick capture went into the first space by name, each remembered in the browser apart."""
    assert client.get("/api/auth/me").json()["appearance"]["home_space"] == ""
    assert client.put("/api/me/appearance", json={"home_space": "Garden"}).json()["home_space"] == "Garden"
    assert client.get("/api/auth/me").json()["appearance"]["home_space"] == "Garden"
    for wrong in ("Garden/Sub", "..", 5):
        assert client.put("/api/me/appearance", json={"home_space": wrong}).status_code == 422
    assert client.put("/api/me/appearance", json={"home_space": ""}).json()["home_space"] == ""


def test_the_week_starts_on_the_day_the_account_chose(client: TestClient, account: Account) -> None:
    """P5.24: the calendar's week always began on Monday."""
    assert client.get("/api/auth/me").json()["appearance"]["week_start"] == "monday"
    assert client.put("/api/me/appearance", json={"week_start": "sunday"}).json()["week_start"] == "sunday"
    assert client.put("/api/me/appearance", json={"week_start": "friday"}).status_code == 422


def test_ticking_one_of_two_identical_lines_after_the_file_changed_guesses_nothing(
    client: TestClient, account: Account, vault: Path
) -> None:
    """P5.25: after lines were added above, the other of two identical tasks stood on the line and was ticked."""
    _garden(vault, {"Twice.md": b"## Home\n- [ ] call\n## Work\n- [ ] call\n"})
    listed = client.get("/api/tasks", params={"today": "2026-10-01", "space": "Garden", "q": "call"}).json()["items"]
    work = next(item for item in listed if item["line"] == 4)
    # Two lines above: the Home task now stands on line 4, where the Work task was listed.
    (vault / "Garden" / "Twice.md").write_bytes(b"intro\nmore\n## Home\n- [ ] call\n## Work\n- [ ] call\n")
    index.scan()
    answer = client.post("/api/tasks/toggle", json={
        "path": work["path"], "line": 4, "raw": work["raw"], "done": True, "today": "2026-10-01", "hash": work["file_hash"],
    })
    assert answer.status_code == 409 and answer.json()["detail"]["code"] == "task_changed"
    assert b"[x]" not in (vault / "Garden" / "Twice.md").read_bytes()
    # With the file as it is, the line counts.
    fresh = client.get("/api/tasks", params={"today": "2026-10-01", "space": "Garden", "q": "call"}).json()["items"]
    last = next(item for item in fresh if item["line"] == 6)
    done = client.post("/api/tasks/toggle", json={
        "path": last["path"], "line": 6, "raw": last["raw"], "done": True, "today": "2026-10-01", "hash": last["file_hash"],
    })
    assert done.status_code == 200, done.text
    assert (vault / "Garden" / "Twice.md").read_bytes().endswith(b"## Work\n- [x] call \xe2\x9c\x85 2026-10-01\n")


# --- Block T: finding ----------------------------------------------------------------------------------------------


def test_a_minus_before_an_operator_leaves_out_what_it_finds(client: TestClient, account: Account, vault: Path) -> None:
    """P4.2: -tag:, -path:, -space:, -file: and -[property] were dropped without a word."""
    _garden(vault, {
        "Beds/Alpha.md": b"---\nstatus: done\n---\nOtter by the pond #fauna\n",
        "Beds/Beta.md": b"Otter in the reeds\n",
        "Shed/Gamma.md": b"Otter on the roof #flora\n",
    })

    def found(q: str) -> list[str]:
        answer = client.get("/api/search/notes", params={"q": q})
        assert answer.status_code == 200, answer.text
        return sorted(note["title"] for note in answer.json()["notes"] if note["path"].startswith("Garden/"))

    assert found("otter") == ["Alpha", "Beta", "Gamma"]
    assert found("otter -tag:fauna") == ["Beta", "Gamma"]
    assert found("otter -path:Shed") == ["Alpha", "Beta"]
    assert found("otter -file:beta") == ["Alpha", "Gamma"]
    assert found("otter -[status:done]") == ["Beta", "Gamma"]
    assert found("otter -space:Garden") == []


def test_or_finds_either_word(client: TestClient, account: Account, vault: Path) -> None:
    """P4.17: OR was a word of its own and found nothing."""
    _garden(vault, {"One.md": b"A heron stood there\n", "Two.md": b"A beaver swam by\n", "Three.md": b"Only reeds\n"})
    answer = client.get("/api/search/notes", params={"q": "heron OR beaver space:Garden"}).json()
    assert sorted(note["title"] for note in answer["notes"]) == ["One", "Two"]
    assert client.get("/api/search/notes", params={"q": "heron OR"}).status_code == 200


def test_names_sort_with_their_numbers(client: TestClient, account: Account, vault: Path) -> None:
    """P4.15: Topic10 came before Topic2."""
    _garden(vault, {"Topic10.md": b"x", "Topic2.md": b"x", "Topic1.md": b"x", "\u00c4rger.md": b"x", "Zebra.md": b"x"})
    names = [file["name"] for file in client.get("/api/folder", params={"path": "Garden"}).json()["files"]]
    assert names == ["\u00c4rger.md", "Topic1.md", "Topic2.md", "Topic10.md", "Zebra.md"]


def test_the_quick_switcher_shows_clean_words_without_the_title_again(
    client: TestClient, account: Account, vault: Path
) -> None:
    """P4.14: the preview began with the title (the note's first heading) and ended in a raw `[[Beta`."""
    long = " ".join(["word"] * 40)
    _garden(vault, {"Alpha.md": f"# Alpha\n\nThe pygmy otters live here, see {long} [[Beta and more]]\n".encode()})
    hits = client.get("/api/search", params={"q": "otters", "space": "Garden"}).json()
    snippet = next(hit["snippet"] for hit in hits if hit["title"] == "Alpha")
    assert "[[" not in snippet
    assert not snippet.replace("\x02", "").startswith("Alpha")


def test_the_progress_tells_when_the_index_changed(client: TestClient, account: Account, vault: Path) -> None:
    """P4.9: a file added outside showed in the sidebar only after a reload; the pages ask the progress anyway."""
    _garden(vault, {"One.md": b"x"})
    before = client.get("/api/index/progress").json()["revision"]
    (vault / "Garden" / "Two.md").write_bytes(b"y")
    index.scan()
    after = client.get("/api/index/progress").json()["revision"]
    assert after > before
    assert client.get("/api/index/progress").json()["revision"] == after


def test_words_are_found_in_the_middle_of_a_word_behind_the_usual_hits(
    client: TestClient, account: Account, vault: Path
) -> None:
    """P4.17: "Otter" did not find "Zwergotter" (only the start of a word counted)."""
    _garden(vault, {
        "Pond.md": b"The otter swims.\n", "Zoo.md": b"Die Zwergotter schlafen.\n", "Rock.md": b"Stones.\n",
        # Every trigram of "wergot" (wer, erg, rgo, got), but not the word: the text decides, not the trigrams.
        "Mix.md": b"Bewerg ergo rgox gotisch\n",
    })
    titles = [note["title"] for note in client.get("/api/search/notes", params={"q": "otter space:Garden"}).json()["notes"]]
    assert titles == ["Pond", "Zoo"]
    hits = [hit["title"] for hit in client.get("/api/search", params={"q": "otter", "space": "Garden"}).json()]
    assert hits[:2] == ["Pond", "Zoo"]
    # Two letters are too few for trigrams: the start of a word only.
    assert [n["title"] for n in client.get("/api/search/notes", params={"q": "ot space:Garden"}).json()["notes"]] == ["Pond"]
    # Left out stays left out.
    assert client.get("/api/search/notes", params={"q": "otter -schlafen space:Garden"}).json()["notes"][0]["title"] == "Pond"
    assert len(client.get("/api/search/notes", params={"q": "otter -schlafen space:Garden"}).json()["notes"]) == 1
    # Candidates are checked against the text: "otteX" shares two trigrams with "otter" and is no hit.
    assert [n["title"] for n in client.get("/api/search/notes", params={"q": "wergot space:Garden"}).json()["notes"]] == ["Zoo"]

    def middle(q: str) -> list[str]:
        return [note["title"] for note in client.get("/api/search/notes", params={"q": f"{q} space:Garden"}).json()["notes"]]

    # Changed, renamed and gone: the trigram index (it keeps no text of its own) follows each time.
    (vault / "Garden" / "Zoo.md").write_bytes(b"Die Riesenotter schlafen.\n")
    index.scan()
    assert middle("senotter") == ["Zoo"]
    assert middle("wergot") == []
    from sqlalchemy import text as sql

    from app.db import engine

    with engine.begin() as connection:
        # The old text left the trigram index too ("zwe" stood only in it).
        assert connection.execute(sql("SELECT count(*) FROM notes_tri WHERE notes_tri MATCH '\"zwe\"'")).scalar() == 0
    moved = client.post("/api/move", json={"source": "Garden/Zoo.md", "destination": "Garden/Gehege.md"})
    assert moved.status_code == 200, moved.text
    assert middle("ehege") == ["Gehege"]
    assert client.delete("/api/files", params={"path": "Garden/Gehege.md"}).status_code == 200
    assert middle("senotter") == []
    # And it still holds together: a full check of the index finds nothing wrong.
    with engine.begin() as connection:
        connection.execute(sql("INSERT INTO notes_tri(notes_tri) VALUES ('integrity-check')"))


def test_a_database_from_before_gets_its_trigram_index(vault: Path) -> None:
    """The trigram index is filled once from the word index at the start."""
    from sqlalchemy import text as sql

    from app.db import engine, init_db

    _garden(vault, {"Old.md": b"Wasserbueffel\n"})
    with engine.begin() as connection:
        connection.execute(sql("INSERT INTO notes_tri(notes_tri) VALUES ('delete-all')"))
        connection.execute(sql("DELETE FROM settings WHERE key = 'midword_index'"))
    init_db()
    with engine.begin() as connection:
        found = "SELECT count(*) FROM notes_tri WHERE notes_tri MATCH '\"bue\" \"uef\" \"eff\"'"
        assert connection.execute(sql(found)).scalar() == 1


def test_a_snippet_cut_inside_a_wiki_link_shows_its_words() -> None:
    """P4.14: a preview ending in `[[Beta` showed the brackets."""
    from app.services import snippets

    assert snippets.plain("see the [[Beta and") == "see the Beta and"
    assert snippets.plain("see [[Beta|the beta]] here") == "see the beta here"


# --- Block W: first steps ----------------------------------------------------------------------------------------------


def test_a_refused_name_says_why(client: TestClient, account: Account) -> None:
    """P1.24: the answer to a name that cannot be used names the character or the rule, not only that it failed."""
    cases = {
        "Plan: one": {"reason": "char", "char": ":"},
        "Notes#2": {"reason": "char", "char": "#"},
        ".hidden": {"reason": "dot"},
        "Trailing.": {"reason": "edge"},
        "CON": {"reason": "reserved", "word": "CON"},
        "aux.notes": {"reason": "reserved", "word": "aux"},
        "tab\tname": {"reason": "control"},
    }
    for name, why in cases.items():
        answer = client.post("/api/spaces", json={"name": name})
        assert answer.status_code in (400, 422), name
        detail = answer.json()["detail"]
        assert detail["code"] == "name_invalid", name
        assert {key: detail.get(key) for key in why} == why, name
    # The same reasons for a folder inside a space.
    assert client.post("/api/spaces", json={"name": "Words"}).status_code == 201
    folder = client.post("/api/folders", json={"parent": "Words", "name": "a|b"})
    assert (folder.json()["detail"].get("reason"), folder.json()["detail"].get("char")) == ("char", "|")

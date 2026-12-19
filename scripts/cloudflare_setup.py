"""Fase 1 in Cloudflare opzetten via de API (alleen standaardbibliotheek).

Draait vanuit .github/workflows/cloudflare-setup.yml. Stappen:
  status  - laat zien wat er al staat (verandert niets)
  zone    - kapitoolradar.nl toevoegen, DNS-records importeren, nameservers tonen
  access  - One-time PIN, testerspolicy en Access-applicatie (na 'pages')
  pages   - leeg Pages-project aanmaken (nog geen deploy, dus niets zichtbaar)
  domein  - eigen domein koppelen; verwijdert de oude GitHub Pages-records (alleen als de zone actief is)

De repo is publiek, dus de logs ook. E-mailadressen van testers worden daarom nooit geprint.

Omgevingsvariabelen:
  CF_SETUP_TOKEN     API-token met de rechten uit CLOUDFLARE.md (tijdelijk, na de setup weggooien)
  CF_ACCOUNT_ID      account-ID
  CF_ACCESS_EMAILS   testers, gescheiden door komma's of regeleinden (alleen nodig voor 'access')
  CF_TEAM            teamnaam voor Zero Trust (standaard: kapitoolradar)
"""

import json
import os
import re
import sys
import urllib.error
import urllib.request

API = "https://api.cloudflare.com/client/v4"
DOMEIN = "kapitoolradar.nl"
PROJECT = "kapitoolradar"
PAGES_HOST = f"{PROJECT}.pages.dev"
HOSTS = [DOMEIN, f"www.{DOMEIN}", PAGES_HOST, f"*.{PAGES_HOST}"]
APP_NAAM = "Kapitoolradar"
POLICY_NAAM = "Kapitoolradar testers"
GITHUB_IPS = {"185.199.108.153", "185.199.109.153", "185.199.110.153", "185.199.111.153"}

TOKEN = os.environ.get("CF_SETUP_TOKEN", "").strip()
ACC = os.environ.get("CF_ACCOUNT_ID", "").strip()


class CFError(Exception):
    def __init__(self, status, errors):
        self.status = status
        self.errors = errors or []
        super().__init__(f"HTTP {status}: " + "; ".join(f"[{e.get('code')}] {e.get('message')}" for e in self.errors))

    def code(self, *codes):
        return any(e.get("code") in codes for e in self.errors)


def cf(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(API + path, data=data, method=method)
    req.add_header("Authorization", f"Bearer {TOKEN}")
    req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            payload = json.loads(r.read() or b"{}")
            status = r.status
    except urllib.error.HTTPError as e:
        status = e.code
        try:
            payload = json.loads(e.read() or b"{}")
        except ValueError:
            payload = {}
    if not payload.get("success", False):
        raise CFError(status, payload.get("errors"))
    return payload.get("result")


def notice(msg):
    print(f"::notice::{msg}")


def waarschuw(msg):
    print(f"::warning::{msg}")


def fout(msg):
    print(f"::error::{msg}")
    sys.exit(1)


# ---------- opzoeken ----------

def zoek_zone():
    res = cf("GET", f"/zones?name={DOMEIN}&account.id={ACC}")
    return res[0] if res else None


def zoek_org():
    try:
        return cf("GET", f"/accounts/{ACC}/access/organizations")
    except CFError as e:
        if e.status in (403, 404) or e.code(12130):
            return None
        raise


def zoek_idp():
    for idp in cf("GET", f"/accounts/{ACC}/access/identity_providers") or []:
        if idp.get("type") == "onetimepin":
            return idp
    return None


def zoek_policy():
    for p in cf("GET", f"/accounts/{ACC}/access/policies") or []:
        if p.get("name") == POLICY_NAAM:
            return p
    return None


def zoek_app():
    for a in cf("GET", f"/accounts/{ACC}/access/apps") or []:
        if a.get("name") == APP_NAAM:
            return a
    return None


def app_hosts(app):
    hosts = {d.get("uri") for d in app.get("destinations") or [] if d.get("uri")}
    hosts |= set(app.get("self_hosted_domains") or [])
    if app.get("domain"):
        hosts.add(app["domain"])
    return hosts


def zoek_project():
    try:
        return cf("GET", f"/accounts/{ACC}/pages/projects/{PROJECT}")
    except CFError as e:
        if e.status == 404:
            return None
        raise


def dns_records(zone_id):
    return cf("GET", f"/zones/{zone_id}/dns_records?per_page=500") or []


def toon_records(records):
    if not records:
        print("  (geen records)")
    for r in sorted(records, key=lambda r: (r["type"], r["name"])):
        prio = f" prio {r['priority']}" if r.get("priority") is not None else ""
        proxy = " [proxied]" if r.get("proxied") else ""
        print(f"  {r['type']:6} {r['name']:32} {r['content']}{prio}{proxy}")


# ---------- stappen ----------

def stap_status():
    zone = zoek_zone()
    if zone:
        print(f"Zone {DOMEIN}: {zone['status']}")
        print("  Nameservers: " + ", ".join(zone.get("name_servers") or []))
    else:
        print(f"Zone {DOMEIN}: bestaat nog niet")
    org = zoek_org()
    print(f"Zero Trust-organisatie: {org.get('auth_domain') if org else 'nog niet aangemaakt'}")
    idp = zoek_idp() if org else None
    print(f"One-time PIN: {'aan' if idp else 'nee'}")
    pol = zoek_policy() if org else None
    if pol:
        n = sum(1 for i in pol.get("include") or [] if "email" in i)
        print(f"Policy '{POLICY_NAAM}': {pol.get('decision')}, {n} e-mailadres(sen)")
    else:
        print(f"Policy '{POLICY_NAAM}': nee")
    app = zoek_app() if org else None
    if app:
        hosts = app_hosts(app)
        print("Access-applicatie: " + ", ".join(sorted(hosts)))
        mist = [h for h in HOSTS if h not in hosts]
        if mist:
            waarschuw("Niet afgeschermd: " + ", ".join(mist))
    else:
        print("Access-applicatie: nee")
    proj = zoek_project()
    if proj:
        print(f"Pages-project: {proj.get('subdomain')}")
        for d in cf("GET", f"/accounts/{ACC}/pages/projects/{PROJECT}/domains") or []:
            print(f"  Domein {d['name']}: {d.get('status')}")
    else:
        print("Pages-project: nog niet aangemaakt")


def stap_zone():
    zone = zoek_zone()
    nieuw = zone is None
    if nieuw:
        zone = cf("POST", "/zones", {"name": DOMEIN, "account": {"id": ACC}, "type": "full"})
        notice(f"Zone {DOMEIN} aangemaakt (Free-plan).")
    else:
        print(f"Zone bestaat al, status: {zone['status']}")

    records = dns_records(zone["id"])
    if not records:
        try:
            cf("POST", f"/zones/{zone['id']}/dns_records/scan")
            records = dns_records(zone["id"])
            print("Bestaande DNS-records gescand.")
        except CFError as e:
            waarschuw(f"Automatisch scannen lukte niet ({e}). Controleer de records in het dashboard.")

    print("\nDNS-records in Cloudflare:")
    toon_records(records)
    if not any(r["type"] == "MX" for r in records):
        waarschuw("Geen MX-records gevonden. Gebruik je mail op kapitoolradar.nl? Neem die records dan "
                  "over van je registrar voordat je de nameservers omzet.")

    print("\nZet bij je registrar de nameservers op:")
    for ns in zone.get("name_servers") or []:
        print(f"  {ns}")
    notice("Nameservers: " + ", ".join(zone.get("name_servers") or []))


def lees_emails():
    raw = os.environ.get("CF_ACCESS_EMAILS", "")
    emails = sorted({e.strip().lower() for e in re.split(r"[,\s;]+", raw) if e.strip()})
    for e in emails:
        print(f"::add-mask::{e}")
    slecht = [e for e in emails if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", e)]
    if slecht:
        fout(f"{len(slecht)} ongeldig(e) e-mailadres(sen) in CF_ACCESS_EMAILS.")
    if not emails:
        fout("Secret CF_ACCESS_EMAILS is leeg. Zet daar minstens je eigen adres in.")
    return emails


def stap_access():
    emails = lees_emails()
    team = (os.environ.get("CF_TEAM") or PROJECT).strip().lower()

    org = zoek_org()
    if not org:
        try:
            org = cf("POST", f"/accounts/{ACC}/access/organizations",
                     {"name": APP_NAAM, "auth_domain": f"{team}.cloudflareaccess.com"})
            notice(f"Zero Trust-organisatie aangemaakt: {team}.cloudflareaccess.com")
        except CFError as e:
            fout(f"Zero Trust-organisatie aanmaken lukte niet ({e}). Doe dit eenmalig in het dashboard: "
                 "Zero Trust openen, teamnaam kiezen en het Free-plan selecteren. Start daarna deze stap opnieuw.")
    else:
        print(f"Zero Trust-organisatie bestaat al: {org.get('auth_domain')}")

    idp = zoek_idp()
    if not idp:
        idp = cf("POST", f"/accounts/{ACC}/access/identity_providers",
                 {"name": "E-mailcode", "type": "onetimepin", "config": {}})
        notice("Inlogmethode One-time PIN toegevoegd.")
    else:
        print("One-time PIN staat al aan.")

    pol_body = {
        "name": POLICY_NAAM,
        "decision": "allow",
        "include": [{"email": {"email": e}} for e in emails],
        "session_duration": "168h",
    }
    pol = zoek_policy()
    if pol:
        pol = cf("PUT", f"/accounts/{ACC}/access/policies/{pol['id']}", pol_body)
        print(f"Policy bijgewerkt: {len(emails)} e-mailadres(sen).")
    else:
        pol = cf("POST", f"/accounts/{ACC}/access/policies", pol_body)
        print(f"Policy aangemaakt: {len(emails)} e-mailadres(sen).")

    def app_body(hosts):
        return {
            "name": APP_NAAM,
            "type": "self_hosted",
            "domain": hosts[0],
            "destinations": [{"type": "public", "uri": h} for h in hosts],
            "session_duration": "168h",
            "allowed_idps": [idp["id"]],
            "auto_redirect_to_identity": True,
            "app_launcher_visible": False,
            "policies": [{"id": pol["id"], "precedence": 1}],
        }

    def opslaan(hosts):
        bestaand = zoek_app()
        if bestaand:
            return cf("PUT", f"/accounts/{ACC}/access/apps/{bestaand['id']}", app_body(hosts))
        return cf("POST", f"/accounts/{ACC}/access/apps", app_body(hosts))

    if not zoek_project():
        fout("Pages-project bestaat nog niet. Draai eerst de stap 'pages', dan kan Access pages.dev afschermen.")
    try:
        app = opslaan(HOSTS)
        notice("Access-applicatie opgeslagen voor alle hostnamen.")
    except CFError as e:
        if not e.code(12130):
            raise
        pages_hosts = [h for h in HOSTS if h.endswith(PAGES_HOST)]
        app = opslaan(pages_hosts)
        waarschuw(f"{DOMEIN} en www kon Cloudflare nog niet toevoegen ({e}). Waarschijnlijk omdat de zone nog "
                  "niet actief is. pages.dev is wel afgeschermd. Draai 'access' opnieuw zodra de zone actief is.")
    print("Afgeschermd: " + ", ".join(sorted(app_hosts(app))))


def stap_pages():
    # Een leeg project heeft geen deploy en toont dus niets. De eerste deploy komt pas uit 'Data bijwerken',
    # en die deployt alleen naar Cloudflare als het secret CLOUDFLARE_API_TOKEN bestaat.
    proj = zoek_project()
    if proj:
        print(f"Pages-project bestaat al: {proj.get('subdomain')}")
    else:
        proj = cf("POST", f"/accounts/{ACC}/pages/projects", {"name": PROJECT, "production_branch": "main"})
        notice(f"Pages-project aangemaakt: {proj.get('subdomain')}")
    if not zoek_org() or not (zoek_app() and {PAGES_HOST, f"*.{PAGES_HOST}"} <= app_hosts(zoek_app())):
        waarschuw("Access schermt pages.dev nog niet af. Draai nu 'access' en zet CLOUDFLARE_API_TOKEN pas daarna.")
    if proj.get("subdomain") and proj["subdomain"] != PAGES_HOST:
        waarschuw(f"Het project kreeg subdomein {proj['subdomain']} in plaats van {PAGES_HOST}. "
                  "Pas HOSTS in dit script aan en draai 'access' opnieuw.")


def stap_domein():
    zone = zoek_zone()
    if not zone:
        fout("Zone bestaat nog niet. Draai eerst de stap 'zone'.")
    if zone["status"] != "active":
        fout(f"Zone is nog '{zone['status']}'. Wacht tot de nameservers zijn omgezet en Cloudflare de zone actief meldt.")
    if not zoek_project():
        fout("Pages-project bestaat nog niet. Draai eerst de stap 'pages'.")

    namen = {DOMEIN, f"www.{DOMEIN}"}
    for r in dns_records(zone["id"]):
        if r["name"] not in namen:
            continue
        oud_github = (
            (r["type"] == "A" and r["content"] in GITHUB_IPS)
            or (r["type"] == "AAAA" and r["content"].lower().startswith("2606:50c0:"))
            or (r["type"] == "CNAME" and r["content"].lower().rstrip(".").endswith("github.io"))
        )
        if oud_github:
            cf("DELETE", f"/zones/{zone['id']}/dns_records/{r['id']}")
            print(f"Verwijderd (GitHub Pages): {r['type']} {r['name']} {r['content']}")

    bestaand = {(r["type"], r["name"]): r for r in dns_records(zone["id"])}
    for naam in sorted(namen):
        r = bestaand.get(("CNAME", naam))
        if r and r["content"].rstrip(".") == PAGES_HOST:
            print(f"CNAME {naam} wijst al naar {PAGES_HOST}.")
        elif r or any(n == naam and t in ("A", "AAAA") for t, n in bestaand):
            waarschuw(f"{naam} heeft nog een ander A/AAAA/CNAME-record. Niet overschreven, controleer in het dashboard.")
        else:
            cf("POST", f"/zones/{zone['id']}/dns_records",
               {"type": "CNAME", "name": naam, "content": PAGES_HOST, "proxied": True, "ttl": 1})
            print(f"CNAME {naam} -> {PAGES_HOST} aangemaakt.")

    for naam in sorted(namen):
        try:
            cf("POST", f"/accounts/{ACC}/pages/projects/{PROJECT}/domains", {"name": naam})
            notice(f"Domein {naam} aan het Pages-project gekoppeld.")
        except CFError as e:
            if "already" in str(e).lower():
                print(f"Domein {naam} was al gekoppeld.")
            else:
                raise
    for d in cf("GET", f"/accounts/{ACC}/pages/projects/{PROJECT}/domains") or []:
        print(f"  {d['name']}: {d.get('status')}")


def stap_diagnose():
    zone = zoek_zone()
    zid = zone["id"] if zone else None
    tests = [
        ("Token (account)", f"/accounts/{ACC}/tokens/verify"),
        ("Token (gebruiker)", "/user/tokens/verify"),
        ("Zones lijst", f"/zones?account.id={ACC}"),
        ("Access-organisatie", f"/accounts/{ACC}/access/organizations"),
        ("Access-apps", f"/accounts/{ACC}/access/apps"),
        ("Pages-projecten", f"/accounts/{ACC}/pages/projects"),
    ]
    if zid:
        tests += [("Zone details", f"/zones/{zid}"), ("DNS-records", f"/zones/{zid}/dns_records")]
    for naam, pad in tests:
        try:
            cf("GET", pad)
            print(f"  OK      {naam}")
        except CFError as e:
            print(f"  FOUT    {naam}: {e}")


STAPPEN = {"diagnose": stap_diagnose, "status": stap_status, "zone": stap_zone, "access": stap_access,
           "pages": stap_pages, "domein": stap_domein}


def main():
    stap = sys.argv[1] if len(sys.argv) > 1 else "status"
    if stap not in STAPPEN:
        fout(f"Onbekende stap '{stap}'. Kies uit: {', '.join(STAPPEN)}")
    if not TOKEN or not ACC:
        fout("Secrets CLOUDFLARE_SETUP_TOKEN en/of CLOUDFLARE_ACCOUNT_ID ontbreken.")
    try:
        cf("GET", "/user/tokens/verify")
    except CFError:
        try:
            cf("GET", f"/accounts/{ACC}/tokens/verify")
        except CFError as e:
            waarschuw(f"Token-controle gaf een fout ({e}); ik ga door, de volgende API-calls laten zien of het werkt.")
    try:
        STAPPEN[stap]()
    except CFError as e:
        fout(f"Cloudflare-API: {e}")


if __name__ == "__main__":
    main()

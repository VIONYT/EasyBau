# ADR 0014: Anmeldung über einen OIDC-Anbieter

Status: angenommen (2026-12-27)

## Kontext

Viele Betreiber haben schon einen eigenen Anmeldedienst (VoidAuth, Authentik, Keycloak) und wollen
nicht für jede Anwendung ein weiteres Passwort. DESIGN.md §3 sieht einen OIDC-Login als optionale
Integration vor. Offen war, wer damit hineinkommt und was für den zweiten Faktor gilt.

## Entscheidung

- **Einrichtung in der `.env`** (`OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`), ein Anbieter
  je Installation, Standard aus. Ein übernommenes Admin-Konto kann den Anbieter nicht austauschen.
- **Nur von Hand verknüpfte Zugänge** (Entscheidung Nutzer): Jede Person verknüpft sich angemeldet
  unter „Sicherheit“ (`oidc_identity`: Issuer + `sub`, je Zugang höchstens eine, je Konto beim
  Anbieter höchstens ein Zugang). Kein Abgleich über die E-Mail-Adresse, kein automatisches Anlegen.
  Verknüpfen und Lösen brauchen wie der zweite Faktor eine frische Anmeldung (30 Minuten).
  Beim Verknüpfen verlangt EasyBau eine sichtbare Anmeldung beim Anbieter (`prompt=login`), damit auf
  einem gemeinsamen Rechner nicht das Konto einer anderen Person verknüpft wird.
- **Eine stille Anmeldung zählt nicht als frisch:** Läuft beim Anbieter noch eine Sitzung, entsteht hier
  ohne jede Eingabe eine neue. `user_session.provider_auth_at` hält deshalb fest, wann sich die Person
  dort wirklich angemeldet hat (`auth_time`, fehlt es: unbekannt = alt). Ist das länger als 30 Minuten her,
  braucht eine Änderung der Anmeldung zuerst Passwort oder Passkey.
- **Der eigene zweite Faktor bleibt** (Entscheidung Nutzer): Er wird auch nach der Anmeldung beim
  Anbieter abgefragt. `OIDC_TRUST_MFA=true` lässt die Abfrage weg. Die Pflicht für Admins, einen
  einzurichten, gilt auch dann: Das Passwort bleibt gültig, und ohne eigenen Faktor könnte jeder,
  der es kennt, selbst einen einrichten.
- **Ablauf:** Authorization Code Flow mit PKCE (S256), `state` und `nonce`; das Geheimnis wird per
  `client_secret_basic` gesendet (Standard von OIDC und VoidAuth). Der Vorgang liegt wie bei WebAuthn
  in `auth_challenge` und ist über ein HttpOnly-Cookie an den Browser gebunden. Der Anbieter leitet auf
  die Seite `/anmelden/oidc` zurück; sie entfernt den Code aus der Adresse und gibt ihn an die API.
- **Bibliothek `openid-client`** (MIT, OpenID-zertifiziert) statt eigener Prüfung: Ein Fehler hier wäre
  eine Lücke in der Anmeldung. Zusätzlich zur TLS-Verbindung wird die Signatur des ID-Tokens geprüft.
- Angefragt wird nur `openid`: keine E-Mail-Adresse, keine Gruppen (Datensparsamkeit).

## Folgen

- Fällt der Anbieter aus, geht die Anmeldung mit Passwort oder Passkey weiter.
- Eine Sperre beim Anbieter beendet laufende Sitzungen nicht und sperrt das Passwort nicht; wer
  ausscheidet, wird weiter in EasyBau entfernt. Kein Back-Channel-Logout, keine Abmeldung beim Anbieter.
- Nicht umgesetzt: Rollen aus Gruppen, mehrere Anbieter, Abschalten der Passwort-Anmeldung, Annehmen
  einer Einladung über den Anbieter.

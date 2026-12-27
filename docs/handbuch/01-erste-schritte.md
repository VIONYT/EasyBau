# 1. Erste Schritte

## Anmelden

Öffnen Sie die Adresse, die Ihnen Ihr Administrator genannt hat (z. B. `https://easybau.ihre-firma.de`), im Browser – am Rechner oder auf dem Handy.

1. E-Mail-Adresse und Passwort eingeben, **Anmelden**.
2. Wenn Sie einen zweiten Faktor eingerichtet haben, folgt der **Zweite Schritt**: Code aus der Authenticator-App eingeben oder **Mit Sicherheitsschlüssel bestätigen** (YubiKey, Fingerabdruck, Face ID).
3. Mit einem eingerichteten Passkey geht es auch ohne Passwort: **Mit Sicherheitsschlüssel oder Passkey anmelden**.
4. Nutzt Ihre Firma einen Anmeldedienst (z. B. VoidAuth), steht dort zusätzlich **Mit … anmelden**. Das klappt, sobald Sie Ihren Zugang einmal unter **Sicherheit** mit Ihrem Konto dort verknüpft haben.

![Anmeldung](../screenshots/macbook-anmeldung.png)

**Passwort vergessen?** Unter dem Anmeldeformular einen Link anfordern. Er kommt per E-Mail und gilt 30 Minuten. Ist kein E-Mail-Versand eingerichtet, erstellt ein Administrator unter **Benutzer › Passwort-Link** einen Link zum persönlichen Übergeben.

### App auf dem Handy installieren

EasyBau ist eine Web-App (PWA). Auf dem iPhone in Safari **Teilen › Zum Home-Bildschirm**, auf Android im Browser-Menü **App installieren**. Danach startet EasyBau wie eine App – und funktioniert auf der Baustelle auch ohne Netz (Kapitel 7).

## Zweiter Faktor (Pflicht für Administratoren)

Unter **Sicherheit**:

- **Schlüssel hinzufügen** – Sicherheitsschlüssel (YubiKey) oder Passkey des Geräts (Fingerabdruck, Face ID, Windows Hello).
- **App einrichten** – QR-Code mit einer Authenticator-App (z. B. Aegis, Google Authenticator, 1Password) scannen und den Code bestätigen.
- **Anmeldung über …** – nur wenn Ihre Firma einen Anmeldedienst nutzt: den eigenen Zugang mit dem Konto dort verknüpfen oder die Verknüpfung wieder entfernen. Liegt Ihre Anmeldung länger als 30 Minuten zurück, melden Sie sich dafür kurz mit Passwort oder Passkey neu an.
- **Meine Unterschrift** – einmal mit Finger, Stift oder Maus unterschreiben; EasyBau setzt sie später in Berichte und Aufmaßblätter ein.

Administratoren müssen einen zweiten Faktor einrichten, bevor sie weiterarbeiten können. Verlieren Sie Schlüssel und Handy, setzt ein anderer Administrator unter **Benutzer › 2FA zurücksetzen** zurück.

![Sicherheit](../screenshots/macbook-sicherheit.png)

## Hoher Kontrast

Unter **Sicherheit › Darstellung** schalten Sie für dieses Gerät einen **hohen Kontrast** ein – dunklere Schrift und Rahmen, gut lesbar bei Sonnenlicht auf der Baustelle. „Wie im Betriebssystem eingestellt“ folgt der Kontrast-Einstellung von iOS, Android, Windows oder macOS.

## E-Mail-Adresse ändern und Sicherheitshinweise

Unter **Sicherheit › E-Mail-Adresse › E-Mail-Adresse ändern** die neue Adresse und Ihr aktuelles Passwort eingeben. EasyBau schickt einen Link an die **neue** Adresse (24 Stunden gültig); erst nach der Bestätigung melden Sie sich damit an. Ihre bisherige Adresse bekommt sofort einen Hinweis. Ohne eingerichteten E-Mail-Versand gilt die neue Adresse sofort (dann als „nicht bestätigt“).

Mit eingerichtetem E-Mail-Versand bekommen Sie außerdem eine E-Mail, wenn

- Ihr Passwort geändert oder zurückgesetzt wurde,
- sich jemand mit Ihrem Zugang von einem **neuen Gerät** (Browser) angemeldet hat – das erste Gerät nach dem Einrichten zählt nicht,
- Ihre E-Mail-Adresse geändert wurde (an die alte Adresse),
- ein Sicherheitsschlüssel oder Passkey hinzugefügt oder entfernt wurde,
- die Authenticator-App eingerichtet oder entfernt wurde,
- Ihr Zugang mit einem Anmeldedienst verknüpft oder die Verknüpfung entfernt wurde,
- die Administration Ihre zweiten Faktoren zurückgesetzt hat.

Waren Sie das nicht, ändern Sie sofort Ihr Passwort (oder nutzen **Passwort vergessen**), entfernen Sie unter **Sicherheit** unbekannte Schlüssel, Passkeys und Verknüpfungen und informieren Sie die Administration.

## Aufbau der Oberfläche

- **Kopfzeile:** Firmenname, Ihr Name, die **Suche** über alles (Projekte, Kontakte, Dokumente samt ihrer Positionen (Kurz- und Langtext), Stammdaten, Eingangsrechnungen, Aufmaßblätter, Berichte samt Inhalt und Dateien der Ablage; genaue Treffer zuerst), **Benachrichtigungen** und **Abmelden**.
- **Hauptbereiche:** Übersicht · Projekte · Rechnungen · Eingangsrechnungen · Kontakte · Stammdaten · Prüfung · Benutzer · Einstellungen · Sicherheit. Sie sehen nur die Bereiche, für die Ihre Rolle Rechte hat.
- **Hinweisleiste** (gelb): fehlende Firmendaten, eine abgelaufene Postfach-Anmeldung o. Ä. – mit **Beheben** springen Sie direkt an die richtige Stelle.

## Übersicht (Startseite)

- **Offene Forderungen** – offen, überfällig, angemahnt; mit **Beträge ausblenden**, wenn jemand mitliest.
- **Fristen** – die nächsten Fristen; **Alle Fristen** öffnet die ganze Liste (unten).
- **Eingangsrechnungen zu prüfen**
- **Heute auf der Baustelle** – die Projekte, auf denen Sie heute eingeplant sind (Plantafel), sonst Ihre Projekte, die heute laufen; **Bericht erfassen** öffnet direkt das Bautagebuch. Hat das Projekt Koordinaten und hat der Betreiber das Wetter eingeschaltet, steht darunter das Wetter des Tages (6–18 Uhr).
- **Offene Angebote und Nachträge** und **Zuletzt bearbeitete Projekte**.

Ohne Netz zeigt die Übersicht die Baustellen und Projekte vom Gerät; Beträge erscheinen erst wieder mit Verbindung.

![Übersicht auf dem iPhone](../screenshots/iphone-uebersicht.png)

## Fristen

Die Seite **Fristen** sammelt, was leicht vergessen wird, sortiert nach Datum und mit dem Weg zum Projekt, Kontakt oder Dokument:

| Frist | Woher sie kommt | Erinnerung |
|---|---|---|
| **Gewährleistung endet** | **Gewährleistung bis** im Projekt (Kapitel 4) | 30 Tage vorher |
| **Sicherheitseinbehalt abrufen** | offene Einbehalte aus Rechnungen und **Einbehalt fällig am** im Projekt | 14 Tage vorher |
| **Freistellungsbescheinigung läuft ab** (§ 48b EStG) | eigene unter **Einstellungen › Firma**, die der Nachunternehmer im Kontakt | 60 bzw. 30 Tage vorher |
| **Offenes Angebot** | versendete Angebote, Kostenvoranschläge und Nachträge ohne Antwort | nach 14 Tagen, spätestens 3 Tage vor Ende der Bindefrist; 90 Tage nach dem Versand verschwindet es hier |
| **Mangel** | Frist in der Mängelliste (Kapitel 7) | am Tag vorher |

Jede Person sieht nur, wofür sie Rechte hat. Steht **Datum fehlt** daneben, ist etwas nachzutragen, z. B. die Gewährleistung nach einer Abnahme.

## Benachrichtigungen

EasyBau benachrichtigt Sie, wenn z. B. ein Bericht unterschrieben, ein Nachtrag beauftragt oder abgelehnt wurde oder eine Rechnung überfällig ist (nur mit Mahnrecht). Für Regieberichte (Stundenlohnzettel) erinnert EasyBau die Projektmitglieder und wer den Bericht angelegt hat, wenn die Frist zum Vorlegen beim Auftraggeber (VOB/B § 15 Abs. 3) heute oder morgen endet oder vor höchstens einer Woche abgelaufen ist. Wer Eingangsrechnungen prüft, erfährt von jeder neuen Eingangsrechnung (hochgeladen oder per E-Mail eingegangen). Fristen in Berichten – etwa die Antwortfrist einer Bedenkenanzeige oder die Frist zur Mängelbeseitigung im Abnahmeprotokoll – melden sich genauso wie die Regiebericht-Frist. Dazu kommen die Erinnerungen aus der Seite **Fristen**, zugewiesene und behobene Mängel und die Antwort eines Kunden auf ein online verschicktes Angebot, auch sein Widerruf. Gelesene Benachrichtigungen werden nach 90 Tagen automatisch entfernt.

**Per E-Mail:** Unten auf der Seite **Benachrichtigungen** wählen Sie je Art, was Sie zusätzlich per E-Mail an Ihre Anmeldeadresse bekommen (Standard: nichts). Das geht nur, wenn der E-Mail-Versand eingerichtet ist. Darunter wählen Sie, ob jede Benachrichtigung **sofort** als eigene E-Mail kommt oder **einmal täglich morgens** als Zusammenfassung. Fristen und überfällige Rechnungen prüft EasyBau jeden Morgen ab 6 Uhr für alle – auch wenn niemand die App geöffnet hat.

**Push auf diesem Gerät:** Hat der Betreiber Push freigeschaltet, erscheint darunter **Auf diesem Gerät einschalten**. Danach kommen die gewählten Arten als Mitteilung auf den Sperrbildschirm von Handy oder PC, auch wenn EasyBau geschlossen ist; ein Tipp darauf öffnet die passende Seite. Auf dem iPhone geht das nur, wenn EasyBau über **Teilen › Zum Home-Bildschirm** hinzugefügt und von dort geöffnet wurde. Beim Abmelden schaltet EasyBau Push auf dem Gerät wieder aus.

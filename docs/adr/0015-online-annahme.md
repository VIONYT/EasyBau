# ADR 0015: Online-Annahme von Angeboten und Nachträgen

Status: angenommen (2026-12-27)

## Kontext

Kunden sollen ein Angebot ohne Ausdruck, Unterschrift und Rücksendung annehmen können. Sie haben keine
Anmeldung in EasyBau, und bei Privatkunden entsteht so ein Fernabsatzvertrag mit Pflichten, die ein
unterschriebenes Papier nicht hat. Ein ganzes Kundenportal (DESIGN.md §2, Phase 2) ist dafür nicht nötig.

Die Rechtslage wurde per Internetrecherche zusammengetragen, **nicht anwaltlich geprüft**.

## Entscheidung

- **Ein Link je Angebot oder Nachtrag** (`/annahme#<Token>`, 256 Bit). Das Token steht im Fragment der
  Adresse und kommt so weder in Server-Protokolle noch in den Referer; in der Datenbank liegt nur der
  SHA-256 (`offer_link`), auch nicht als gespeicherte Antwort für Wiederholungen. Es gilt immer nur der
  neueste Link; er läuft mit der Bindefrist ab, ohne Bindefrist nach 30 Tagen (höchstens ein Jahr).
- **Der Kunde antwortet auf das archivierte Original.** Dessen SHA-256 steht in der Antwort
  (`offer_response`, je Dokument eine, unveränderlich) und in der **Annahmeerklärung** (PDF/A,
  `acceptance_pdf`, ins Belegarchiv). Name getippt genügt, Zeichnen ist freiwillig (Barrierefreiheit).
  Die Zeichnung liegt nur in diesem PDF, nicht als wiederverwendbares Bild.
- **Ganz oder gar nicht** (Entscheidung Nutzer): auch bei Nachträgen. Teilweise beauftragen kann weiter
  das Büro; der Kunde schreibt Wünsche in die Nachricht.
- **Knopf „Zahlungspflichtig beauftragen“** direkt unter Leistung und Gesamtpreis inkl. Umsatzsteuer
  (§ 312j Abs. 2 und 3 BGB).
- **Privatkunden mit Widerruf** (Entscheidung Nutzer): Ob der Kunde Verbraucher ist, legt das Büro beim
  Link fest (Vorschlag: Kontakt ist eine Person). Voraussetzung sind eine hinterlegte
  **Widerrufsbelehrung** der Firma, das Bundesland (Feiertage am Fristende) und eingerichteter E-Mail-Versand. Der Text wird im Link eingefroren.
  Die Bestätigung geht mit Angebot, Annahmeerklärung, Belehrung und Link per E-Mail (dauerhafter
  Datenträger, § 312f BGB). Auf derselben Seite steht die ganze Zeit **„Vertrag widerrufen“ →
  „Widerruf bestätigen“** (§ 356a BGB), der Eingang wird mit Inhalt, Datum und Uhrzeit bestätigt.
- **Der Widerruf hängt von nichts anderem ab:** nicht vom Status, einer neueren Version, einer
  geschriebenen Rechnung oder dem Mailserver. Er wird immer festgehalten und gemeldet. Kommt er
  rechtzeitig und ist noch nichts darauf aufgebaut, steht das Angebot danach auf „abgelehnt“. Kommt er nach
  Fristende oder gibt es schon eine Auftragsbestätigung oder Rechnung, entscheidet das Büro: Der Auftrag
  bleibt stehen, bis es den Widerruf annimmt (eine Rechnung vorher stornieren). Aus einem widerrufenen Angebot entsteht keine Auftragsbestätigung; vor
  einer Rechnung dazu warnt die Prüfung.
- **Bilder aus dem Internet:** Die Unterschrift wird erst dekodiert, wenn der Link gültig und unbeantwortet
  ist, mit Grenzen für Pixel und das Farbprofil (ein kleines PNG kann sonst hunderte MB belegen) und
  höchstens zehn Antwortversuchen je Link in 15 Minuten.
- **Kein Idempotency-Key** auf den öffentlichen Routen (er braucht eine Anmeldung): Eine Wiederholung
  erkennt die gespeicherte Antwort und liefert denselben Stand.

## Folgen

- Die Seite muss aus dem Internet erreichbar sein. Wer EasyBau nur im Firmennetz oder per VPN betreibt,
  gibt am Reverse-Proxy genau die benötigten Pfade frei (Betriebsdokumentation, Abschnitt 5) oder
  verzichtet auf die Funktion.
- Die Widerrufsfrist wird mit 14 Tagen ab dem Tag nach der Annahme berechnet (§§ 187, 193, 355 BGB). Ohne
  oder mit falscher Belehrung ist sie länger; das kann EasyBau nicht prüfen.
- Wer den Link hat, kann antworten: Die Identität wird nicht geprüft (einfache elektronische Signatur,
  Beweis durch E-Mail-Adresse, Zeit und Prüfsumme). Für Formvorschriften reicht das nicht.
- Nicht umgesetzt: Rückfragen des Kunden im Dialog, Auswahl einzelner Positionen oder Alternativen,
  Online-Annahme von Kostenvoranschlägen, Anzahlung, Erinnerung des Kunden per E-Mail.

# 4. Projekte

Alles hängt am **Projekt** (der Baustelle): Dokumente, Aufmaß, Bautagebuch, Berichte und Dateien.

## Projekt anlegen

**Projekte › Neues Projekt:** Projektname, Kunde und Ort der Baustelle genügen. Unter **Weitere Angaben** folgen Anschrift der Baustelle (**Adresse des Kunden übernehmen**), Zeitraum, Status und Mitarbeitende. Die Projektnummer vergibt EasyBau automatisch. **Breitengrad/Längengrad** der Baustelle sind freiwillig (für das Wetter auf der Übersicht); auf der Baustelle trägt **Aktuellen Standort übernehmen** sie vom Handy ein.

Die Projektliste lässt sich nach Text, **Status**, **Zeitraum** und **Mitarbeitende** („Nur meine Projekte“) filtern.

![Projektliste](../screenshots/macbook-projekte.png)

## Im Projekt

Ein Projekt hat sieben Bereiche:

| Bereich | Inhalt |
|---|---|
| **Übersicht** | Kunde, Baustelle (mit **Karte öffnen**), Mitarbeitende, **Kennzahlen** und **Vertragssumme** |
| **Dokumente** | Angebote, Aufträge, Nachträge, Rechnungen, Gutschriften |
| **Aufmaß** | Angebots- und Leistungsaufmaß (Kapitel 6) |
| **Bautagebuch** | tägliche Bautagesberichte (Kapitel 7) |
| **Berichte** | Regieberichte, Abnahme, Bedenken- und Behinderungsanzeige (Kapitel 7) |
| **Mängel** | Mängelliste mit Fotos, Zuständigen und Fristen (Kapitel 7) |
| **Ablage** | Pläne, Fotos, Verträge in Ordnern; **Foto aufnehmen** direkt mit der Handykamera |

![Projektübersicht](../screenshots/macbook-projekt.png)

### Abnahme und Gewährleistung

Unter **Bearbeiten** tragen Sie **Abnahme am** ein (ein unterschriebenes Abnahmeprotokoll füllt das Feld selbst, wenn es leer ist). Zwei Knöpfe schlagen die üblichen Fristen vor:

- **VOB/B:** Gewährleistung 4 Jahre (§ 13 Abs. 4), Einbehalt fällig nach 2 Jahren (§ 17 Abs. 8),
- **BGB:** 5 Jahre für beides (§ 634a).

Das sind Vorschläge ohne Rechtsberatung. Es gilt, was im Vertrag steht, z. B. 2 Jahre für bestimmte Teile oder eine andere Frist für den Einbehalt; ändern Sie die Daten dann von Hand. EasyBau erinnert vor dem Ende (**Fristen**, Kapitel 1), auch wenn das Projekt schon archiviert ist.

### Kennzahlen

- **Soll-Stunden** aus der Kalkulation des Auftrags und der beauftragten Nachträge,
- **Auftragssumme**, **Abgerechnet**, **Noch abzurechnen**, **Bezahlt**, **Offene Forderungen**,
- **Kosten** aus bestätigten Eingangsrechnungen je Kostenart und ein vorläufiger **Deckungsbeitrag**.

![Kennzahlen](../screenshots/macbook-kennzahlen.png)

### Nachkalkulation

Mit dem Recht, Preise zu sehen, steht unter den Kennzahlen die **Nachkalkulation**: je Kostenart (Lohn, Material, Geräte, Fremdleistung, Sonstiges) das **Soll** aus der Kalkulation – Auftragsbestätigung und beauftragte Nachträge, ohne Auftrag das letzte Angebot – gegen das **Ist**:

- **Lohn:** freigegebene Zeiten × Kostensatz der Lohngruppe der Person (unter **Benutzer** je Person wählbar, sonst die erste aktive Lohngruppe). Der Kostensatz wird bei der **Freigabe** festgehalten: Ändert sich später die Lohngruppe oder ihr Satz, bleiben die Kosten freigegebener Zeiten gleich. Noch nicht freigegebene Zeiten zählen nicht und werden genannt.
- **Eingangsrechnungen:** bestätigte Kostenzuweisungen auf das Projekt.
- **Erfasste Kosten:** Kosten ohne Eingangsrechnung (eigene Maschinen, Barbelege, Entsorgung) – mit dem Recht, Projekte zu bearbeiten, unter **Kosten erfassen**; Gutschriften mit Minus. **Bearbeiten** ändert Datum, Art, Beschreibung und Betrag.

**Je Position:** Ist der Auftrag fertiggestellt, lassen sich Zeiten beim Erfassen einer Position des Auftrags (oder eines beauftragten Nachtrags) zuordnen. Die Tabelle **Je Position** zeigt für diese Positionen Stunden und Lohn im Ist gegen das Soll aus der Kalkulation; darunter steht, wie viele freigegebene Stunden keiner Position zugeordnet sind. Ebenso lassen sich **erfasste Kosten** und die **Zuweisungen einer Eingangsrechnung** (bei Zuweisung auf ein Projekt) einer Position zuordnen; die Spalte **Material u. a.** zeigt dann diese Kosten gegen Material, Geräte, Fremdleistung und Sonstiges aus der Kalkulation (Kosten der Art Lohn zählen zum Lohn der Position).

Positionen ohne Kalkulation gehen mit ihrem Verkaufspreis ins Soll und stehen in einer eigenen Zeile. Der **Deckungsbeitrag** ist im Soll Auftragssumme minus Soll-Kosten, im Ist abgerechnet minus Ist-Kosten (alles netto).

### Vertragssumme

Hauptauftrag plus beauftragte Nachträge – und welche Nachträge angeboten, offen oder abgelehnt sind. Nur Positionen aus dem Hauptauftrag und beauftragten Nachträgen dürfen abgerechnet werden.

![Vertragssumme](../screenshots/macbook-vertragssumme.png)

### Offline verfügbar machen

Vor dem Weg auf eine Baustelle ohne Netz: **Offline verfügbar machen** speichert das Projekt mit Aufmaß, Bautagebuch und Mängeln auf dem Gerät (Kapitel 7).

## Plantafel

Die **Plantafel** zeigt alle Projekte mit Zeitraum (Start und Ende am Projekt) als Balken auf einer Zeitleiste nach Kalenderwochen. Wochenenden, Feiertage und der heutige Tag sind markiert.

- **Ansicht:** nach **Projekten** (eine Zeile je Projekt, Balken = Projektzeitraum) oder nach **Mitarbeitenden** (eine Zeile je Person, Balken = ihre **Einsätze**).
- **Zeitraum:** 4, 8 oder 13 Wochen; mit **Früher**, **Heute** und **Später** blättern.
- **Ändern** (mit dem Recht, Projekte zu bearbeiten): Balken ziehen verschiebt das Projekt bzw. den Einsatz, der rechte Rand ändert das Ende. Mit der Tastatur verschieben die Pfeiltasten um einen Tag, Umschalt und Pfeiltasten ändern das Ende. Antippen öffnet das Projekt bzw. zeigt den Einsatz mit **Projekt öffnen** und **Einsatz entfernen**.
- Projekte ohne Start und Ende erscheinen nicht; Projekte ohne Ende laufen bis zum rechten Rand.

### Einsätze planen

Ein **Einsatz** legt fest, wer von wann bis wann auf welchem Projekt arbeitet. In der Ansicht **Mitarbeitende** öffnet **Einsatz planen** das Formular (Person, Projekt, Von, Bis, Notiz); ein einzelner Tag ist Von = Bis. Wer eingeplant wird, wird automatisch Mitglied des Projekts.

- Ist eine Person an einem Tag mehrfach eingeplant (z. B. vormittags und nachmittags auf zwei Baustellen), ist das erlaubt; die Balken sind gestrichelt umrandet und tragen den Hinweis „am selben Tag mehrfach eingeplant“.
- **Heute auf der Baustelle** auf der Übersicht zeigt die Projekte, auf denen Sie heute eingeplant sind. Ohne Einsatz für heute erscheinen wie bisher Ihre Projekte, die heute laufen.
- Einsätze stehen in der Datenschutzauskunft der Person.
- Wer eingeplant wird, bekommt eine **Benachrichtigung** (auch wenn der Einsatz verschoben wird).

### Abwesenheiten

Urlaub, Krankheit, Berufsschule oder Sonstiges trägt das Büro (Recht, Projekte zu bearbeiten) in der Ansicht **Mitarbeitende** über **Abwesenheit eintragen** ein (Person, Art, Von, Bis, Notiz). Abwesenheiten erscheinen als graue Balken in der Zeile der Person und lassen sich wie Einsätze verschieben, verlängern und entfernen. Ein Einsatz an einem Tag, an dem die Person abwesend ist, wird gestrichelt markiert – er bleibt aber erlaubt.

Alle sehen, dass jemand **abwesend** ist; den Grund und die Notiz sehen nur das Büro und die Person selbst. Abwesenheiten stehen in der Datenschutzauskunft der Person.

Für einen einzelnen Tag lässt sich **Halber Tag** ankreuzen (z. B. halber Urlaubstag); wird die Abwesenheit danach auf mehrere Tage verlängert, gilt sie wieder als ganze Tage. Wer an einem Tag mit Abwesenheit Zeiten erfasst, darf das – die Zeiterfassung zeigt dazu einen Hinweis.

### Urlaubskonten

Unter **Zeiten › Urlaub** trägt das Büro je Person und Jahr den **Anspruch** und den **Rest Vorjahr** ein (ganze oder halbe Tage; den Rest rechnet EasyBau nicht selbst ins neue Jahr). Genommen und geplant zählen die Abwesenheiten der Art Urlaub: Arbeitstage laut **Einstellungen › Arbeitszeiten**, ohne Feiertage, ein halber Tag zählt 0,5. **Verbleibend** = Anspruch + Rest Vorjahr − genommen − geplant. Jede Person sieht ihr eigenes Konto, das Büro alle.

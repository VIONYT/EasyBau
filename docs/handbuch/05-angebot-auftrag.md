# 5. Angebot und Auftrag

## Dokument anlegen

Im Projekt unter **Dokumente › Neues Dokument** die Art wählen (Angebot, Kostenvoranschlag, Auftragsbestätigung, Rechnung, Gutschrift …). Mit **Positionen übernehmen aus** entsteht das Dokument aus einem vorhandenen – z. B. die Auftragsbestätigung aus dem Angebot oder die Rechnung aus der Auftragsbestätigung. **Dokument erstellen**.

## Kopfdaten

Unter **Kopfdaten**: Betreff, Datum, **Empfänger**, **Ansprechpartner (z. Hd.)** – eine Person, die im Kontakt der Organisation als Ansprechpartner verknüpft ist; sie steht als „z. Hd. …“ im Anschriftfeld –, Leistungsort, Bindefrist, Gesamtrabatt, **Steuerfall** (normal, § 13b, steuerfrei), Anfangs- und Schlusstext, **Lohnkostenanteil ausweisen (§ 35a EStG)**.

## Leistungsverzeichnis

Mit den Schaltflächen unter dem Leistungsverzeichnis fügen Sie hinzu:

- **+ Titel** – Gliederung (Ordnungszahlen 1, 1.1, 1.1.1 entstehen automatisch),
- **+ Position** – Kurztext, Langtext, Menge, Einheit, Einheitspreis,
- **+ Pauschale**, **+ Bedarfsposition**, **+ Alternativposition**, **+ Text**,
- **+ Aus Stammdaten** – Leistung oder Material aus den Stammdaten,
- **+ Bild** – ein Foto oder eine Skizze aus der Projektablage.

**Mengen aus Aufmaß übernehmen** setzt die Mengen der Positionen aus dem Angebotsaufmaß (Kapitel 6).

![Angebot](../screenshots/macbook-angebot.png)

## Kalkulation

Bei jeder Position öffnet **Kalkulation** die Kostenzeilen: Lohn (Stunden × Lohngruppe), Material, Gerät, Fremdleistung, Sonstiges – jeweils mit Zuschlag. EasyBau berechnet daraus den Einheitspreis, die Marge und die Soll-Stunden. **Interne Kalkulation (erscheint nicht im Dokument)** zeigt die Summe für das ganze Angebot.

### Zielpreis

Der Kunde nennt ein Budget? **Preis anpassen (Zielpreis)** – gewünschten Nettobetrag eingeben, **Vorschau**, dann **Zielpreis übernehmen**. EasyBau passt die Zuschläge der kalkulierten Positionen an; Kosten bleiben gleich. Positionen unter den Kosten werden angezeigt.

## Fertigstellen, drucken, versenden

- **Vorschau / Drucken** zeigt die Seite auf dem Briefpapier.
- **Fertigstellen** vergibt die Nummer (z. B. `A-00101`) und friert Empfänger und Firmendaten ein. Danach ist das Dokument unveränderlich.
- **PDF** lädt das Original (PDF/A) herunter, **Per E-Mail senden** verschickt es mit Vorlage, CC/BCC und automatischen Anhängen. Unter **Aus dem Projekt anhängen** kommen Pläne und Fotos aus der Ablage sowie Aufmaßblätter und Berichte als PDF dazu (zusammen höchstens 18 MB); die erzeugten PDFs liegen danach in der Ablage im Ordner **Versendet**, und per E-Mail versendete Dateien lassen sich nicht mehr löschen.
- **Als versendet markieren**, später **Beauftragt** oder **Abgelehnt**.

![Druckansicht nach DIN 5008](../screenshots/macbook-angebot-druck.png)

### Online-Annahme

Statt auf Papier kann der Kunde ein fertiges Angebot (oder einen Nachtrag) online annehmen:

1. **Online-Annahme › Link erstellen.** Ist der Kunde Verbraucher, setzen Sie das Häkchen **Privatkunde** (bei Personen ist es vorbelegt). Ohne Datum gilt der Link bis zum Ende der Bindefrist, sonst 30 Tage.
2. Der Link steht danach im Text unter **Per E-Mail senden**. Sie können ihn auch kopieren; er wird nur einmal angezeigt. **Neuen Link erstellen** sperrt den alten, **Link sperren** schließt die Seite.
3. Der Kunde öffnet den Link ohne Anmeldung, sieht Positionen, Preise und das PDF und tippt auf **Zahlungspflichtig beauftragen** oder **Angebot ablehnen**. Ein Name genügt, die gezeichnete Unterschrift ist freiwillig. Annehmen geht nur ganz; Wünsche schreibt der Kunde in die Nachricht.
4. Sie bekommen sofort eine Benachrichtigung. Das Angebot steht auf **Beauftragt**, die **Annahmeerklärung (PDF)** mit Zeit und Prüfsumme liegt am Dokument. Die Auftragsbestätigung erstellen Sie wie gewohnt.

**Privatkunden** haben bei einem online geschlossenen Vertrag in der Regel ein Widerrufsrecht. Deshalb geht das erst, wenn

- Ihre **Widerrufsbelehrung** unter **Einstellungen › Dokumente** steht (amtliches Muster in der seit 19.06.2026 gültigen Fassung verwenden und prüfen lassen),
- das Bundesland unter **Einstellungen › Firma** gewählt ist (Fällt das Fristende auf einen Feiertag, endet die Frist am nächsten Werktag.) und
- der E-Mail-Versand eingerichtet ist, denn Auftrag und Widerruf müssen per E-Mail bestätigt werden.

Der Kunde kann dann 14 Tage lang über denselben Link **Vertrag widerrufen**; er und Sie bekommen den Eingang mit Datum und Uhrzeit bestätigt. Beginnen Sie vor Ablauf der Frist nur, wenn der Kunde das verlangt hat (Häkchen auf der Seite, steht in der Annahmeerklärung). Nach einem rechtzeitigen Widerruf steht das Angebot auf **Abgelehnt**, und es lässt sich keine Auftragsbestätigung mehr daraus erstellen. Kommt der Widerruf nach Fristende oder gibt es schon eine Auftragsbestätigung oder Rechnung, bleibt der Auftrag stehen: Sie entscheiden und tippen gegebenenfalls auf **Widerruf annehmen** (eine Rechnung vorher stornieren). Kam die Bestätigung nicht an, senden Sie sie mit **Bestätigung erneut senden** noch einmal.

EasyBau prüft nicht, ob Ihre Belehrung richtig ist und ob ein Kunde Verbraucher ist. Im Zweifel setzen Sie das Häkchen; auch eine Wohnungseigentümergemeinschaft kann Verbraucher sein.

### Versionen

Ändert sich ein fertiges Angebot, legt **Neue Version anlegen** eine bearbeitbare Kopie an. Beim Fertigstellen bekommt sie die Nummer mit Zusatz, z. B. `A-00101-V2`. In der Übersicht zählt nur die neueste Version als offenes Angebot. Sobald eine neuere Version fertiggestellt ist, gelten ältere als **ersetzt**: Eine Auftragsbestätigung oder ein anderes Folgedokument lässt sich nur noch aus der neuesten Version erstellen.

**Vergleichen** neben einer anderen Version zeigt, was sich geändert hat: neue, entfallene und geänderte Positionen (Text, Menge, Einheitspreis, Gesamtpreis) und die Differenz der Nettosumme. Eine Position bleibt dieselbe, auch wenn sie neu nummeriert wurde.

## Ausschreibung per GAEB (X83 → X84 → X86)

Öffentliche und viele private Auftraggeber verschicken das Leistungsverzeichnis als GAEB-Datei. Im Projekt unter **Dokumente › GAEB importieren** die Datei (`.x83`, auch `.x81`/`.x82`, GAEB DA XML 3.2, 3.3 oder 3.4) wählen und **Vorschau** tippen. Die Vorschau zeigt Titel, Positionen und Hinweistexte, und was den Import verhindert:

- **Unbekannte Einheit:** Kürzel wie `m2`, `St` oder `psch` werden den eigenen Einheiten zugeordnet (Kürzel, Name oder Alias). Fehlt eine, legen Sie sie in Einstellungen › Einheiten mit dem GAEB-Kürzel an und prüfen erneut.
- **Ungültige Mengen** verhindern den Import.

**Zuschlagspositionen** (Zuschlag in Prozent auf andere Positionen) kommen als Pauschalposition (1 psch) ins Angebot: Den Zuschlagsbetrag tragen Sie als Preis ein; im X84 steht er wieder als Zuschlagsposition.

**Angebot anlegen** erzeugt einen neuen Angebotsentwurf mit den Titeln, Kurz- und Langtexten, Mengen und den **Ordnungszahlen der Ausschreibung** (z. B. `01.02.0010`). Bedarfspositionen ohne Gesamtbetrag, Alternativ- und Pauschalpositionen werden als solche übernommen, entfallene Positionen nicht. Tragen Sie die Preise ein (direkt oder per Kalkulation) und laden Sie mit **GAEB X84 (Angebotsabgabe)** die Datei für den Auftraggeber herunter. Die Ordnungszahlen bleiben fest, auch in Auftragsbestätigung und Rechnungen; eigene zusätzliche Positionen haben keine GAEB-Ordnungszahl und müssen vor der X84-Abgabe wieder entfernt werden. Die eingelesene Datei liegt unverändert im Ordner **GAEB** der Projektablage.

**Auftrag (X86):** Erteilt der Auftraggeber den Auftrag als GAEB-Datei, lesen Sie die `.x86` ebenso unter **GAEB importieren** ein – das Angebot muss fertiggestellt sein. Die Vorschau zeigt, was der Auftrag gegenüber dem Angebot ändert: andere Mengen oder Einheitspreise, gewählte Alternativ- und beauftragte Bedarfspositionen, entfallene Positionen. Positionen, die im Angebot fehlen, verhindern den Import. **Auftragsbestätigung anlegen** erzeugt den Entwurf aus dem Angebot mit diesen Änderungen. Ein geänderter Preis einer kalkulierten Position wird über die Zuschläge erreicht, die Kosten bleiben; geht das nicht auf den Cent genau, wird die Kalkulation dieser Position entfernt und das angezeigt.

## Auftragsbestätigung (Hauptauftrag)

Nach der Beauftragung: **Neues Dokument › Auftragsbestätigung**, **Positionen übernehmen aus** dem Angebot, **Fertigstellen**. Die Auftragsbestätigung ist der Hauptauftrag des Projekts – Grundlage für Nachträge, Aufmaß und Rechnungen.

## Lieferschein

**Neues Dokument › Lieferschein**, **Positionen übernehmen aus** der Auftragsbestätigung: Jede Position bekommt die Menge, die noch nicht geliefert ist (Auftrag minus fertige Lieferscheine); voll gelieferte Positionen fallen weg. Die Mengen lassen sich ändern, nicht gelieferte Positionen löschen. Das PDF zeigt nur Position, Menge und Text – keine Preise und Summen.

- **Fertigstellen** ohne Unterschrift: Das PDF hat eine Zeile „Ware erhalten“ zum Unterschreiben auf Papier.
- **Unterschreiben und fertigstellen:** Die Person, die die Ware annimmt, trägt ihren Namen ein und unterschreibt auf dem Gerät. Name, Uhrzeit und Unterschrift stehen danach unveränderbar im Lieferschein und im PDF.

Abgerechnet wird über die Rechnung (**Lieferscheine übernehmen**, siehe Rechnungen).

**Stornieren …** (mit Grund) geht, solange der Lieferschein in keiner Rechnung steht. Er bleibt mit Nummer und PDF erhalten, seine Mengen zählen danach nicht mehr als geliefert.


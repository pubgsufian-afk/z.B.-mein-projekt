# Stundenzettel-Unterschriften – Entwurf
- Mitarbeiter: nur eigenes Konto, nur abgeschlossene Kalendermonate, serverseitig erzeugte Version. Administration: ausschließlich owner/admin, separate Gegenzeichnung durch anderen Admin bei eigenen Stunden.
- Unveränderliche PDF-Versionen mit SHA-256, Zeitstempel und Versionshash der Stunden; Korrekturen bleiben möglich, alte Version wird als veraltet ausgewiesen, erneute Unterschrift nötig.
- Vor Produktionsfreigabe: Migration in Vorschau prüfen, Build und Richtlinientests ausführen, zwei getrennte Mitarbeiterkonten und zwei Admin-Konten testen, direkte API-Aufrufe auf fremde IDs/Manager ablehnen, PDF-Bild und Namen auf kurzen und mehrseitigen Monaten prüfen, parallele Einreichung und Änderung testen, Benachrichtigung nur an berechtigte Empfänger prüfen. Keine echten Personalunterlagen in Test-Logs.
- Elektronische handschriftliche Bestätigung, keine qualifizierte elektronische Signatur.

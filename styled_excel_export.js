// Styled Multi-Sheet XLSX Exporter (preserves red highlight for gender-mismatched schools)
(function (global) {
    'use strict';

    const CRC_TABLE = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        }
        CRC_TABLE[i] = c >>> 0;
    }

    function computeCrc32(bytes) {
        let crc = 0xFFFFFFFF;
        for (let i = 0; i < bytes.length; i++) {
            crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
        }
        return (crc ^ 0xFFFFFFFF) >>> 0;
    }

    function encodeUtf8(str) {
        if (typeof TextEncoder !== 'undefined') {
            return new TextEncoder().encode(str);
        }
        const utf8 = unescape(encodeURIComponent(str));
        const arr = new Uint8Array(utf8.length);
        for (let i = 0; i < utf8.length; i++) {
            arr[i] = utf8.charCodeAt(i);
        }
        return arr;
    }

    function createZipBytes(entries) {
        const localParts = [];
        const centralParts = [];
        let offset = 0;

        entries.forEach(entry => {
            const nameBytes = encodeUtf8(entry.name);
            const dataBytes = (entry.data instanceof Uint8Array) ? entry.data : encodeUtf8(String(entry.data));
            const crc = computeCrc32(dataBytes);
            const size = dataBytes.length;

            // Local file header (30 bytes + filename)
            const localHeader = new Uint8Array(30 + nameBytes.length);
            const lv = new DataView(localHeader.buffer);
            lv.setUint32(0, 0x04034B50, true); // Local header signature
            lv.setUint16(4, 20, true);         // Version needed
            lv.setUint16(6, 0x0800, true);     // UTF-8 filename flag
            lv.setUint16(8, 0, true);          // Compression method: STORE
            lv.setUint16(10, 0, true);         // Mod time
            lv.setUint16(12, 0x5421, true);    // Mod date
            lv.setUint32(14, crc, true);       // CRC-32
            lv.setUint32(18, size, true);      // Compressed size
            lv.setUint32(22, size, true);      // Uncompressed size
            lv.setUint16(26, nameBytes.length, true);
            lv.setUint16(28, 0, true);         // Extra length
            localHeader.set(nameBytes, 30);

            localParts.push(localHeader, dataBytes);

            // Central directory header (46 bytes + filename)
            const centralHeader = new Uint8Array(46 + nameBytes.length);
            const cv = new DataView(centralHeader.buffer);
            cv.setUint32(0, 0x02014B50, true); // Central header signature
            cv.setUint16(4, 20, true);         // Version made by
            cv.setUint16(6, 20, true);         // Version needed
            cv.setUint16(8, 0x0800, true);     // UTF-8 filename flag
            cv.setUint16(10, 0, true);         // Compression method: STORE
            cv.setUint16(12, 0, true);         // Mod time
            cv.setUint16(14, 0x5421, true);    // Mod date
            cv.setUint32(16, crc, true);       // CRC-32
            cv.setUint32(20, size, true);      // Compressed size
            cv.setUint32(24, size, true);      // Uncompressed size
            cv.setUint16(28, nameBytes.length, true);
            cv.setUint16(30, 0, true);         // Extra length
            cv.setUint16(32, 0, true);         // Comment length
            cv.setUint16(34, 0, true);         // Disk number
            cv.setUint16(36, 0, true);         // Internal attrs
            cv.setUint32(38, 0, true);         // External attrs
            cv.setUint32(42, offset, true);    // Local header offset
            centralHeader.set(nameBytes, 46);

            centralParts.push(centralHeader);
            offset += localHeader.length + size;
        });

        let centralSize = 0;
        centralParts.forEach(p => { centralSize += p.length; });

        // End of central directory record (22 bytes)
        const eocd = new Uint8Array(22);
        const ev = new DataView(eocd.buffer);
        ev.setUint32(0, 0x06054B50, true);
        ev.setUint16(4, 0, true);
        ev.setUint16(6, 0, true);
        ev.setUint16(8, entries.length, true);
        ev.setUint16(10, entries.length, true);
        ev.setUint32(12, centralSize, true);
        ev.setUint32(16, offset, true);
        ev.setUint16(20, 0, true);

        const totalLength = offset + centralSize + eocd.length;
        const output = new Uint8Array(totalLength);
        let pos = 0;
        localParts.forEach(p => { output.set(p, pos); pos += p.length; });
        centralParts.forEach(p => { output.set(p, pos); pos += p.length; });
        output.set(eocd, pos);

        return output;
    }

    function escapeXmlCell(str) {
        return String(str ?? '')
            .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&apos;');
    }

    function colIndexToLetter(index) {
        let col = '';
        let n = index + 1;
        while (n > 0) {
            const rem = (n - 1) % 26;
            col = String.fromCharCode(65 + rem) + col;
            n = Math.floor((n - 1) / 26);
        }
        return col;
    }

    function buildStylesXml() {
        return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
            '<fonts count="3">' +
                '<font><sz val="11"/><color rgb="FF000000"/><name val="Arial"/></font>' +
                '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Arial"/></font>' +
                '<font><b/><sz val="11"/><color rgb="FFC62828"/><name val="Arial"/></font>' +
            '</fonts>' +
            '<fills count="4">' +
                '<fill><patternFill patternType="none"/></fill>' +
                '<fill><patternFill patternType="gray125"/></fill>' +
                '<fill><patternFill patternType="solid"><fgColor rgb="FF003366"/><bgColor indexed="64"/></patternFill></fill>' +
                '<fill><patternFill patternType="solid"><fgColor rgb="FFFFEBEE"/><bgColor indexed="64"/></patternFill></fill>' +
            '</fills>' +
            '<borders count="3">' +
                '<border><left/><right/><top/><bottom/><diagonal/></border>' +
                '<border>' +
                    '<left style="thin"><color rgb="FFCCCCCC"/></left>' +
                    '<right style="thin"><color rgb="FFCCCCCC"/></right>' +
                    '<top style="thin"><color rgb="FFCCCCCC"/></top>' +
                    '<bottom style="thin"><color rgb="FFCCCCCC"/></bottom>' +
                    '<diagonal/>' +
                '</border>' +
                '<border>' +
                    '<left style="thin"><color rgb="FFEF9A9A"/></left>' +
                    '<right style="thin"><color rgb="FFEF9A9A"/></right>' +
                    '<top style="thin"><color rgb="FFEF9A9A"/></top>' +
                    '<bottom style="thin"><color rgb="FFEF9A9A"/></bottom>' +
                    '<diagonal/>' +
                '</border>' +
            '</borders>' +
            '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
            '<cellXfs count="3">' +
                '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
                '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
                '<xf numFmtId="0" fontId="2" fillId="3" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
            '</cellXfs>' +
            '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
            '</styleSheet>';
    }

    function buildWorksheetXml(rows, sheetIndex, isMismatchFn) {
        const headers = Array.isArray(rows[0]) ? rows[0] : [];
        let genderColIdx = -1;
        const schoolColSet = new Set();

        headers.forEach((h, idx) => {
            const label = String(h || '').trim();
            if (genderColIdx === -1 && label.includes('جنس')) {
                genderColIdx = idx;
            }
            if (label.includes('الخيار')) {
                schoolColSet.add(idx);
            }
        });

        // Compute column widths
        const colWidths = [];
        rows.forEach(row => {
            if (!Array.isArray(row)) return;
            row.forEach((cell, cIdx) => {
                const len = String(cell ?? '').length;
                colWidths[cIdx] = Math.max(colWidths[cIdx] || 12, Math.min(len + 6, 45));
            });
        });

        let colsXml = '';
        if (colWidths.length > 0) {
            colsXml = '<cols>' + colWidths.map((w, i) =>
                `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`
            ).join('') + '</cols>';
        }

        const rowsXml = rows.map((row, rIdx) => {
            if (!Array.isArray(row)) return '';
            const rowNum = rIdx + 1;
            const rowGender = (rIdx > 0 && genderColIdx >= 0) ? row[genderColIdx] : '';

            const cellsXml = row.map((cell, cIdx) => {
                const ref = colIndexToLetter(cIdx) + rowNum;
                let styleId = 0;

                if (rIdx === 0) {
                    styleId = 1; // Header style
                } else if (genderColIdx >= 0 && schoolColSet.has(cIdx) && typeof isMismatchFn === 'function') {
                    if (isMismatchFn(rowGender, cell)) {
                        styleId = 2; // Red mismatch style
                    }
                }

                if (typeof cell === 'number' && Number.isFinite(cell)) {
                    return `<c r="${ref}" s="${styleId}"><v>${cell}</v></c>`;
                }
                const text = escapeXmlCell(cell);
                return `<c r="${ref}" s="${styleId}" t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
            }).join('');

            const heightAttr = rIdx === 0 ? ' ht="24" customHeight="1"' : ' ht="20" customHeight="1"';
            return `<row r="${rowNum}"${heightAttr}>${cellsXml}</row>`;
        }).join('');

        const tabSelected = sheetIndex === 0 ? ' tabSelected="1"' : '';
        return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
            `<sheetViews><sheetView${tabSelected} rightToLeft="1" workbookViewId="0"/></sheetViews>` +
            '<sheetFormatPr defaultRowHeight="20"/>' +
            colsXml +
            `<sheetData>${rowsXml}</sheetData>` +
            '</worksheet>';
    }

    function buildStyledXlsxBytes(sheetsMap, sanitizeSheetNameFn, isMismatchFn) {
        const usedNames = new Set();
        const sheets = [];

        Object.keys(sheetsMap).forEach(title => {
            const rows = sheetsMap[title];
            if (!rows || rows.length <= 1) return;
            const safeName = typeof sanitizeSheetNameFn === 'function'
                ? sanitizeSheetNameFn(title, usedNames)
                : String(title || 'بيانات').substring(0, 31);
            sheets.push({ name: safeName, rows });
        });

        if (sheets.length === 0) return null;

        const entries = [];

        // [Content_Types].xml
        const sheetOverrides = sheets.map((_, i) =>
            `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
        ).join('');
        entries.push({
            name: '[Content_Types].xml',
            data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
                '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
                '<Default Extension="xml" ContentType="application/xml"/>' +
                '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
                '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
                sheetOverrides +
                '</Types>'
        });

        // _rels/.rels
        entries.push({
            name: '_rels/.rels',
            data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
                '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
                '</Relationships>'
        });

        // xl/workbook.xml
        const sheetsTagXml = sheets.map((s, i) =>
            `<sheet name="${escapeXmlCell(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
        ).join('');
        entries.push({
            name: 'xl/workbook.xml',
            data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
                '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
                `<sheets>${sheetsTagXml}</sheets>` +
                '</workbook>'
        });

        // xl/_rels/workbook.xml.rels
        const sheetRelsXml = sheets.map((_, i) =>
            `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
        ).join('');
        const stylesRelId = `rId${sheets.length + 1}`;
        entries.push({
            name: 'xl/_rels/workbook.xml.rels',
            data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
                sheetRelsXml +
                `<Relationship Id="${stylesRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
                '</Relationships>'
        });

        // xl/styles.xml
        entries.push({
            name: 'xl/styles.xml',
            data: buildStylesXml()
        });

        // xl/worksheets/sheetN.xml
        sheets.forEach((s, i) => {
            entries.push({
                name: `xl/worksheets/sheet${i + 1}.xml`,
                data: buildWorksheetXml(s.rows, i, isMismatchFn)
            });
        });

        return createZipBytes(entries);
    }

    function exportStyledMultiSheetXlsx(sheetsMap, fileName, sanitizeSheetNameFn, isMismatchFn) {
        const bytes = buildStyledXlsxBytes(sheetsMap, sanitizeSheetNameFn, isMismatchFn);
        if (!bytes) {
            alert('لا توجد بيانات لتصديرها');
            return false;
        }
        const blob = new Blob([bytes], {
            type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = fileName + '.xlsx';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        return true;
    }

    global.buildStyledXlsxBytes = buildStyledXlsxBytes;
    global.exportStyledMultiSheetXlsx = exportStyledMultiSheetXlsx;
})(typeof window !== 'undefined' ? window : globalThis);

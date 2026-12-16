// =========================================================================
// تصدير جدولي صفحة إدارة المدارس (المطبقين + المباشرة والانفكاك) إلى Excel
// إضافة مستقلة لا تمس أي كود آخر
// =========================================================================
(function () {
    function getSafeSchoolFileName() {
        const titleEl = document.getElementById('principal-school-title');
        const raw = titleEl ? titleEl.textContent.trim() : 'المدرسة';
        return raw.replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_').slice(0, 60) || 'المدرسة';
    }

    function extractTableRows(tableId) {
        const table = document.getElementById(tableId);
        if (!table) return null;

        const headers = [];
        table.querySelectorAll('thead tr th').forEach(th => {
            headers.push(th.textContent.trim());
        });

        const dataRows = [];
        table.querySelectorAll('tbody tr').forEach(tr => {
            const cells = Array.from(tr.querySelectorAll('td'));
            if (cells.length === 0) return;
            // تجاهل صف "لا يوجد طلاب" الذي يمتد عبر عدة أعمدة
            if (cells.length === 1 && cells[0].hasAttribute('colspan')) return;

            const row = cells.map(td => {
                const input = td.querySelector('input, select, textarea');
                if (input) return String(input.value || '').trim();
                return td.textContent.trim();
            });
            dataRows.push(row);
        });

        return { headers, dataRows };
    }

    function downloadExcelSheet(sheetName, fileName, headers, dataRows) {
        if (typeof XLSX === 'undefined') {
            alert('عذراً، مكتبة تصدير Excel غير محمّلة.');
            return;
        }
        if (!dataRows || dataRows.length === 0) {
            alert('لا توجد بيانات في الجدول لحفظها في ملف Excel.');
            return;
        }

        const schoolTitle = (document.getElementById('principal-school-title')?.textContent || '').trim();
        const aoa = [];
        if (schoolTitle) {
            aoa.push([schoolTitle]);
            aoa.push([]);
        }
        aoa.push(headers);
        dataRows.forEach(r => aoa.push(r));

        const ws = XLSX.utils.aoa_to_sheet(aoa);
        ws['!cols'] = headers.map((h, i) => {
            let maxLen = h.length;
            dataRows.forEach(r => {
                const v = String(r[i] || '');
                if (v.length > maxLen) maxLen = v.length;
            });
            return { wch: Math.min(Math.max(maxLen + 4, 10), 40) };
        });

        const wb = XLSX.utils.book_new();
        wb.Workbook = wb.Workbook || {};
        wb.Workbook.Views = [{ RTL: true }];
        XLSX.utils.book_append_sheet(wb, ws, sheetName);
        XLSX.writeFile(wb, fileName);
    }

    window.exportPrincipalTable1ToExcel = function () {
        const extracted = extractTableRows('principal-table');
        if (!extracted) return;
        const schoolPart = getSafeSchoolFileName();
        downloadExcelSheet(
            'قائمة المطبقين',
            `قائمة_المطبقين_${schoolPart}.xlsx`,
            extracted.headers,
            extracted.dataRows
        );
    };

    window.exportPrincipalTable2ToExcel = function () {
        const extracted = extractTableRows('principal-dates-table');
        if (!extracted) return;
        const schoolPart = getSafeSchoolFileName();
        downloadExcelSheet(
            'المباشرة والانفكاك',
            `جدول_المباشرة_والانفكاك_${schoolPart}.xlsx`,
            extracted.headers,
            extracted.dataRows
        );
    };
})();

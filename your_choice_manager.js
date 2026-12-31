// =========================================================================
// إدارة صفحة ( اختيارك ) — رفع ملف Excel للنتائج ومزامنتها عبر Firebase
// =========================================================================
(function () {
    const FB_ROOT = 'accepted_choices';
    let _pendingRecords = [];
    let _pendingFileName = '';
    let _currentRecordsMap = {};

    function getFirebaseDb() {
        if (typeof db !== 'undefined' && db && typeof db.ref === 'function') return db;
        if (typeof firebase !== 'undefined' && firebase.database) return firebase.database();
        return null;
    }

    function toAsciiDigits(str) {
        return String(str || '').replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660));
    }

    function normCode(code) {
        return toAsciiDigits(code).trim().replace(/[\s\-_]+/g, '').toUpperCase();
    }

    function cleanDisplayCode(code) {
        return toAsciiDigits(code).trim().replace(/\s+/g, '').toUpperCase();
    }

    function normArabicName(name) {
        if (typeof window.normalizeArabicName === 'function') {
            return window.normalizeArabicName(name);
        }
        return String(name || '')
            .trim()
            .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
            .replace(/[أإآٱ]/g, 'ا')
            .replace(/ة/g, 'ه')
            .replace(/ى/g, 'ي')
            .replace(/ئ/g, 'ي')
            .replace(/ؤ/g, 'و')
            .replace(/\s+/g, ' ')
            .replace(/(^|\s)عبد\s+ال/g, '$1عبدال')
            .trim();
    }

    function sanitizeFirebaseKey(key) {
        return String(key || '').replace(/[.#$\[\]\/]/g, '_');
    }

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function showChoiceAdminAlert(html, type) {
        const el = document.getElementById('your-choice-mgr-alert');
        if (!el) return;
        el.style.display = 'block';
        if (type === 'success') {
            el.style.background = '#e8f5e9';
            el.style.color = '#1b5e20';
            el.style.borderColor = '#a5d6a7';
        } else if (type === 'warn') {
            el.style.background = '#fff8e1';
            el.style.color = '#8d6e00';
            el.style.borderColor = '#ffe082';
        } else {
            el.style.background = '#ffebee';
            el.style.color = '#c62828';
            el.style.borderColor = '#ffcdd2';
        }
        el.innerHTML = html;
    }

    // اكتشاف أعمدة الاسم والكود والمدرسة (الخيار الأول) من صف العناوين في ملف Excel
    function detectColumns(rows) {
        let headerRowIdx = -1;
        let nameCol = -1;
        let codeCol = -1;
        let schoolCol = -1;

        const maxScan = Math.min(rows.length, 10);
        for (let r = 0; r < maxScan; r++) {
            const row = rows[r];
            if (!Array.isArray(row)) continue;
            let nIdx = -1, cIdx = -1, s1Idx = -1, sGenericIdx = -1;

            row.forEach((cell, idx) => {
                const text = String(cell == null ? '' : cell).trim().toLowerCase();
                if (!text) return;

                if (cIdx === -1 && /(كود|الكود|\bcode\b|\bcod\b|رمز الطالب)/.test(text) && !/مدرس/.test(text)) {
                    cIdx = idx;
                }
                if (nIdx === -1 && /(اسم الطالب|الاسم الرباعي|الاسم الثلاثي|الاسم الكامل|^الاسم$|student.?name|^name$)/.test(text)) {
                    nIdx = idx;
                }
                // أولوية قصوى لعمود الخيار الأول أو المدرسة المقبول بها
                if (s1Idx === -1 && /(خيار\s*أول|خيار\s*اول|الخيار\s*الأول|الخيار\s*الاول|المدرسة\s*الأولى|المدرسة\s*الاولى|المدرسة\s*المقبول|المدرسة\s*التي\s*قبل|school\s*1|first\s*choice)/.test(text)) {
                    s1Idx = idx;
                } else if (sGenericIdx === -1 && /(اسم\s*المدرسة|المدرسة|مدرسة|school)/.test(text) && !/(ثاني|ثالث|كود|2|3)/.test(text)) {
                    sGenericIdx = idx;
                }
            });

            const foundSchool = s1Idx !== -1 ? s1Idx : sGenericIdx;
            const foundCount = (nIdx !== -1 ? 1 : 0) + (cIdx !== -1 ? 1 : 0) + (foundSchool !== -1 ? 1 : 0);
            if (foundCount >= 2) {
                headerRowIdx = r;
                nameCol = nIdx;
                codeCol = cIdx;
                schoolCol = foundSchool;
                break;
            }
        }

        return { headerRowIdx, nameCol, codeCol, schoolCol };
    }

    function parseYourChoiceExcelRows(rows) {
        if (!Array.isArray(rows) || rows.length === 0) {
            return { records: [], skipped: 0, error: 'الملف فارغ.' };
        }

        const { headerRowIdx, nameCol, codeCol, schoolCol } = detectColumns(rows);
        const startRow = headerRowIdx !== -1 ? headerRowIdx + 1 : 0;
        const codeRegex = /^[A-Za-z]{2,4}-?[0-9٠-٩]{2,6}$/;

        const records = [];
        let skipped = 0;

        for (let r = startRow; r < rows.length; r++) {
            const row = rows[r];
            if (!Array.isArray(row)) continue;
            const cells = row.map(c => String(c == null ? '' : c).trim());
            if (cells.every(c => !c)) continue;

            let name = nameCol !== -1 ? (cells[nameCol] || '') : '';
            let code = codeCol !== -1 ? (cells[codeCol] || '') : '';
            let school = schoolCol !== -1 ? (cells[schoolCol] || '') : '';

            // إذا لم يُعثر على العناوين، استنتج الأعمدة تلقائياً (الكود + الاسم + المدرسة)
            if (headerRowIdx === -1) {
                const nonEmpty = cells.filter(Boolean);
                const codeIdx = nonEmpty.findIndex(v => codeRegex.test(cleanDisplayCode(v)));
                if (codeIdx !== -1) {
                    code = nonEmpty[codeIdx];
                    const others = nonEmpty.filter((_, idx) => idx !== codeIdx && !/^\d+$/.test(_));
                    name = others[0] || '';
                    school = others[1] || '';
                }
            }

            code = cleanDisplayCode(code);
            name = name.replace(/\s+/g, ' ').trim();
            school = school.replace(/\s+/g, ' ').trim();

            if (!code || !name || !school) {
                skipped++;
                continue;
            }

            records.push({
                code: code,
                normCode: normCode(code),
                name: name,
                school: school
            });
        }

        return { records, skipped, headerDetected: headerRowIdx !== -1 };
    }

    function updateChoiceUploadUi(fileName, parsed) {
        const infoEl = document.getElementById('your-choice-file-info');
        const replaceBtn = document.getElementById('your-choice-save-replace-btn');
        const mergeBtn = document.getElementById('your-choice-save-merge-btn');

        if (infoEl) {
            if (!fileName || !parsed) {
                infoEl.textContent = 'لم يتم اختيار ملف Excel بعد.';
                infoEl.style.color = '#666';
            } else {
                const sampleHtml = parsed.records.slice(0, 3).map(r =>
                    `<span style="display:inline-block; background:#eef6fc; padding:2px 8px; border-radius:4px; margin:2px; font-size:0.83rem;"><b>${escapeHtml(r.code)}</b> — ${escapeHtml(r.name)} ← <b style="color:#1e7e34;">${escapeHtml(r.school)}</b></span>`
                ).join('');
                infoEl.innerHTML = `📄 الملف: <b>${escapeHtml(fileName)}</b> — تم قراءة <b style="color:#1e7e34;">${parsed.records.length}</b> طالب (تم تجاهل ${parsed.skipped} صف غير مكتمل)<br><div style="margin-top:0.4rem;">معاينة: ${sampleHtml}</div>`;
                infoEl.style.color = '#222';
            }
        }

        const ready = Boolean(parsed && parsed.records && parsed.records.length > 0);
        if (replaceBtn) replaceBtn.disabled = !ready;
        if (mergeBtn) mergeBtn.disabled = !ready;
    }

    window.triggerYourChoiceExcelUpload = function () {
        const input = document.getElementById('your-choice-excel-file');
        if (input) {
            input.value = '';
            input.click();
        }
    };

    window.handleYourChoiceExcelFile = async function (event) {
        const file = event && event.target && event.target.files ? event.target.files[0] : null;
        if (!file) return;

        if (typeof XLSX === 'undefined') {
            showChoiceAdminAlert('❌ مكتبة قراءة Excel (XLSX) غير محمّلة.', 'error');
            return;
        }

        try {
            const buffer = await file.arrayBuffer();
            const workbook = XLSX.read(new Uint8Array(buffer), { type: 'array' });
            const combinedRecords = [];
            let totalSkipped = 0;
            const sheetSummaries = [];

            workbook.SheetNames.forEach(sheetName => {
                const ws = workbook.Sheets[sheetName];
                const sheetRows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
                const sheetParsed = parseYourChoiceExcelRows(sheetRows);
                if (sheetParsed.records.length > 0) {
                    sheetParsed.records.forEach(r => combinedRecords.push(r));
                    sheetSummaries.push(`${sheetName}: ${sheetParsed.records.length}`);
                }
                totalSkipped += sheetParsed.skipped || 0;
            });

            const parsed = {
                records: combinedRecords,
                skipped: totalSkipped,
                sheetCount: workbook.SheetNames.length,
                sheetSummaries: sheetSummaries
            };
            _pendingRecords = parsed.records;
            _pendingFileName = file.name;
            updateChoiceUploadUi(file.name, parsed);

            if (parsed.records.length === 0) {
                showChoiceAdminAlert('⚠️ لم يتم العثور على صفوف مكتملة (الاسم + الكود + المدرسة الخيار الأول). تأكد من وجود أعمدة: الاسم، الكود، والمدرسة (أو الخيار الأول).', 'warn');
            } else {
                const sheetsNote = parsed.sheetSummaries.length > 1
                    ? `<br>📑 الشيتات المقروءة (${parsed.sheetSummaries.length}): ${escapeHtml(parsed.sheetSummaries.join(' | '))}`
                    : '';
                showChoiceAdminAlert(`🔍 تم فحص الملف بنجاح: جاهز لرفع <b>${parsed.records.length}</b> طالب إلى صفحة «اختيارك».${sheetsNote}<br>اضغط زر <b>«اعتماد ورفع الملف»</b> لحفظه.`, 'success');
            }
        } catch (err) {
            console.error('handleYourChoiceExcelFile error:', err);
            _pendingRecords = [];
            _pendingFileName = '';
            updateChoiceUploadUi('', null);
            showChoiceAdminAlert('❌ تعذر قراءة ملف Excel: ' + escapeHtml(err && err.message ? err.message : err), 'error');
        }
    };

    function buildRecordsMap(recordsList, baseMap) {
        const map = baseMap ? JSON.parse(JSON.stringify(baseMap)) : {};
        recordsList.forEach(item => {
            const fbKey = sanitizeFirebaseKey(item.normCode);
            if (!fbKey) return;
            const entry = {
                code: item.code,
                name: item.name,
                school: item.school
            };
            if (!Array.isArray(map[fbKey])) {
                map[fbKey] = [entry];
            } else {
                const nn = normArabicName(item.name);
                const existingIdx = map[fbKey].findIndex(x => normArabicName(x.name) === nn);
                if (existingIdx !== -1) {
                    map[fbKey][existingIdx] = entry;
                } else {
                    map[fbKey].push(entry);
                }
            }
        });
        return map;
    }

    window.saveYourChoiceExcel = async function (mode) {
        if (!_pendingRecords || _pendingRecords.length === 0) {
            showChoiceAdminAlert('يرجى اختيار ملف Excel صالح أولاً.', 'warn');
            return;
        }
        const fbDb = getFirebaseDb();
        if (!fbDb) {
            showChoiceAdminAlert('❌ تعذر الاتصال بقاعدة البيانات Firebase.', 'error');
            return;
        }

        const replaceBtn = document.getElementById('your-choice-save-replace-btn');
        const mergeBtn = document.getElementById('your-choice-save-merge-btn');
        if (replaceBtn) replaceBtn.disabled = true;
        if (mergeBtn) mergeBtn.disabled = true;

        try {
            let finalMap;
            if (mode === 'merge') {
                const snap = await fbDb.ref(`${FB_ROOT}/records`).once('value');
                finalMap = buildRecordsMap(_pendingRecords, snap.val() || {});
            } else {
                finalMap = buildRecordsMap(_pendingRecords, null);
            }

            let totalCount = 0;
            Object.values(finalMap).forEach(arr => {
                if (Array.isArray(arr)) totalCount += arr.length;
            });

            const now = new Date().toISOString();
            await fbDb.ref(FB_ROOT).set({
                meta: {
                    count: totalCount,
                    fileName: _pendingFileName,
                    updatedAt: now
                },
                records: finalMap
            });

            const uploadedName = _pendingFileName;
            _pendingRecords = [];
            _pendingFileName = '';
            updateChoiceUploadUi('', null);

            showChoiceAdminAlert(`✅ تم رفع الملف <b>${escapeHtml(uploadedName)}</b> بنجاح! إجمالي الطلبة المفعّلين في صفحة «اختيارك» الآن: <b>${totalCount}</b> طالب.`, 'success');
        } catch (err) {
            console.error('saveYourChoiceExcel error:', err);
            showChoiceAdminAlert('❌ تعذر حفظ البيانات في Firebase: ' + escapeHtml(err && err.message ? err.message : err), 'error');
            if (replaceBtn) replaceBtn.disabled = false;
            if (mergeBtn) mergeBtn.disabled = false;
        }
    };

    window.clearYourChoiceData = async function () {
        if (!confirm('هل أنت متأكد من مسح جميع نتائج صفحة «اختيارك»؟')) return;
        const fbDb = getFirebaseDb();
        if (!fbDb) return;
        try {
            await fbDb.ref(FB_ROOT).remove();
            showChoiceAdminAlert('🗑️ تم مسح بيانات صفحة «اختيارك» بنجاح.', 'warn');
        } catch (err) {
            showChoiceAdminAlert('❌ تعذر المسح: ' + escapeHtml(err && err.message ? err.message : err), 'error');
        }
    };

    window.downloadYourChoiceTemplate = function () {
        if (typeof XLSX === 'undefined') {
            showChoiceAdminAlert('❌ مكتبة Excel غير محمّلة.', 'error');
            return;
        }
        const ws = XLSX.utils.aoa_to_sheet([
            ['الاسم الرباعي', 'الكود', 'الخيار الأول'],
            ['حيدر فليح كاظم خليوي', 'HE0098', 'متوسطة الذاريات للبنات']
        ]);
        const wb = XLSX.utils.book_new();
        wb.Workbook = { Views: [{ RTL: true }] };
        XLSX.utils.book_append_sheet(wb, ws, 'اختيارك');
        XLSX.writeFile(wb, 'نموذج_صفحة_اختيارك.xlsx');
    };

    function updateMetaDisplay(meta) {
        const countEl = document.getElementById('your-choice-total-count');
        const metaEl = document.getElementById('your-choice-meta-info');
        const count = meta && typeof meta.count === 'number' ? meta.count : 0;
        if (countEl) countEl.textContent = count.toLocaleString('en-US');
        if (metaEl) {
            if (meta && meta.fileName) {
                const dateStr = meta.updatedAt ? new Date(meta.updatedAt).toLocaleString('ar-IQ') : '';
                metaEl.textContent = `آخر ملف مرفوع: ${meta.fileName}${dateStr ? ' (' + dateStr + ')' : ''}`;
            } else {
                metaEl.textContent = 'لم يتم رفع ملف نتائج بعد.';
            }
        }
    }

    function initSync() {
        const fbDb = getFirebaseDb();
        if (!fbDb) return;
        const countEl = document.getElementById('your-choice-total-count');
        if (!countEl) return;

        try {
            fbDb.ref(`${FB_ROOT}/meta`).on('value', snap => {
                updateMetaDisplay(snap.val());
            }, err => console.warn('your_choice meta listener:', err));
        } catch (e) {
            console.warn('your_choice init warning:', e);
        }
    }

    window._parseYourChoiceExcelRows = parseYourChoiceExcelRows;

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initSync);
    } else {
        initSync();
    }
})();

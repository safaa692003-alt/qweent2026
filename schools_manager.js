// =========================================================================
// إدارة المدارس والأكواد من لوحة التحكم (مزامنة فورية مع Firebase)
// =========================================================================
(function () {
    const FB_NODE = 'schools_extra';
    const LS_KEY = 'schools_extra';
    const FB_DELETED_NODE = 'schools_deleted';
    const LS_DELETED_KEY = 'schools_deleted';
    const FB_REQUESTS_NODE = 'school_add_requests';

    let _baseSchools = null;
    let _extraSchools = [];
    let _deletedSchoolsMap = {};
    let _schoolRequests = [];
    let _activeRequestFbKey = '';
    let _loadedExtraFromFirebase = false;
    let _loadedDeletedFromFirebase = false;
    let _loadPromise = null;
    let _activeView = 'extra'; // 'extra' | 'duplicates' | 'all' | 'deleted' | 'requests'

    function getFirebaseDb() {
        if (typeof db !== 'undefined' && db && typeof db.ref === 'function') return db;
        if (typeof firebase !== 'undefined' && firebase.database) return firebase.database();
        return null;
    }

    function getTargetSchoolArrays() {
        const arrays = [];
        if (typeof SCHOOLS_DB !== 'undefined' && Array.isArray(SCHOOLS_DB)) {
            arrays.push(SCHOOLS_DB);
        }
        if (Array.isArray(window.SCHOOLS_DB) && arrays.indexOf(window.SCHOOLS_DB) === -1) {
            arrays.push(window.SCHOOLS_DB);
        }
        return arrays;
    }

    function captureBaseSchools() {
        if (_baseSchools !== null) return _baseSchools;
        const targets = getTargetSchoolArrays();
        if (targets.length > 0) {
            _baseSchools = targets[0].slice();
        } else {
            _baseSchools = [];
        }
        return _baseSchools;
    }

    function toAsciiDigits(str) {
        return String(str || '').replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x0660));
    }

    function cleanSchoolCode(code) {
        return toAsciiDigits(code).trim().replace(/\s+/g, '').toUpperCase();
    }

    function safeFirebaseKey(code) {
        return cleanSchoolCode(code).replace(/[.#$\[\]\/]/g, '_');
    }

    function cleanSchoolName(name) {
        return String(name || '').trim().replace(/\s+/g, ' ');
    }

    function normArabic(str) {
        if (typeof window.normalizeArabicName === 'function') {
            return window.normalizeArabicName(str);
        }
        return String(str || '')
            .trim()
            .replace(/[\u064B-\u065F\u0670]/g, '')
            .replace(/[أإآٱ]/g, 'ا')
            .replace(/ة/g, 'ه')
            .replace(/ى/g, 'ي')
            .replace(/\s+/g, ' ');
    }

    function normLooseName(str) {
        return normArabic(str)
            .replace(/[()\-_.,\/]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function normSchoolCompare(str) {
        return normLooseName(str).replace(/^(مدرسه|المدرسه)\s+/, '').trim();
    }

    function normalizePhoneNumber(raw) {
        let digits = toAsciiDigits(raw).replace(/\D/g, '');
        if (digits.startsWith('00964')) {
            digits = '0' + digits.slice(5);
        } else if (digits.startsWith('964')) {
            digits = '0' + digits.slice(3);
        }
        if (digits.startsWith('007')) {
            digits = digits.slice(1);
        }
        return digits;
    }

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function isBaseSchoolDeleted(code) {
        const c = cleanSchoolCode(code);
        return Boolean(c && _deletedSchoolsMap[c]);
    }

    function getActiveBaseSchools() {
        return captureBaseSchools().filter(s => s && !isBaseSchoolDeleted(s.code));
    }

    function getAllTaggedActiveSchools() {
        const extraTagged = _extraSchools.map(x => ({
            code: x.code,
            name: x.name,
            sector: x.sector,
            list: String(x.list || '1'),
            addedAt: x.addedAt || '',
            _fbKey: x._fbKey || '',
            _source: 'extra'
        }));
        const baseTagged = getActiveBaseSchools().map(x => ({
            code: cleanSchoolCode(x.code),
            name: cleanSchoolName(x.name),
            sector: String(x.sector || '').trim(),
            list: String(x.list || '1').trim(),
            _fbKey: '',
            _source: 'base'
        }));
        return extraTagged.concat(baseTagged);
    }

    function mergeIntoSchoolArrays() {
        const activeBase = getActiveBaseSchools();
        const targets = getTargetSchoolArrays();
        const merged = activeBase.concat(_extraSchools.map(s => ({
            code: s.code,
            name: s.name,
            sector: s.sector,
            list: s.list
        })));

        targets.forEach(arr => {
            arr.length = 0;
            for (let i = 0; i < merged.length; i++) {
                arr.push(merged[i]);
            }
        });
        window.SCHOOLS_EXTRA = _extraSchools;
        window.SCHOOLS_DELETED = Object.values(_deletedSchoolsMap);
    }

    function refreshDependentUIs() {
        try {
            const adminSector = document.getElementById('admin-student-sector');
            if (adminSector && adminSector.value && typeof adminPopulateSchools === 'function') {
                adminPopulateSchools();
            }
        } catch (_) {}

        try {
            const schoolPage = document.getElementById('school-selection');
            if (schoolPage && schoolPage.classList.contains('active') && typeof populateSchoolSelects === 'function') {
                populateSchoolSelects();
            }
        } catch (_) {}

        try {
            const principalSector = document.getElementById('principal-sector-select');
            const principalSchool = document.getElementById('principal-school-select');
            if (principalSector && principalSector.value && (!principalSchool || !principalSchool.value) && typeof onPrincipalSectorChange === 'function') {
                onPrincipalSectorChange();
            }
        } catch (_) {}
    }

    function applyExtraSnapshot(snapshot) {
        const list = [];
        if (snapshot && typeof snapshot.forEach === 'function') {
            snapshot.forEach(child => {
                const val = child.val();
                if (val && val.code && val.name && val.sector) {
                    list.push({
                        code: cleanSchoolCode(val.code),
                        name: cleanSchoolName(val.name),
                        sector: String(val.sector).trim(),
                        list: String(val.list || '1').trim(),
                        addedAt: val.addedAt || '',
                        _fbKey: child.key
                    });
                }
            });
        }
        _extraSchools = list;
        _loadedExtraFromFirebase = true;
        try {
            localStorage.setItem(LS_KEY, JSON.stringify(list));
        } catch (_) {}
        mergeIntoSchoolArrays();
        refreshDependentUIs();
        renderAllViews();
    }

    function applyDeletedSnapshot(snapshot) {
        const map = {};
        if (snapshot && typeof snapshot.forEach === 'function') {
            snapshot.forEach(child => {
                const val = child.val();
                if (val && val.code) {
                    const c = cleanSchoolCode(val.code);
                    map[c] = {
                        code: c,
                        name: cleanSchoolName(val.name || ''),
                        sector: String(val.sector || '').trim(),
                        list: String(val.list || '1').trim(),
                        deletedAt: val.deletedAt || '',
                        _fbKey: child.key
                    };
                }
            });
        }
        _deletedSchoolsMap = map;
        _loadedDeletedFromFirebase = true;
        try {
            localStorage.setItem(LS_DELETED_KEY, JSON.stringify(map));
        } catch (_) {}
        mergeIntoSchoolArrays();
        refreshDependentUIs();
        renderAllViews();
    }

    function hydrateFromCache() {
        captureBaseSchools();
        let changed = false;
        try {
            const cached = JSON.parse(localStorage.getItem(LS_KEY) || '[]');
            if (Array.isArray(cached) && cached.length > 0) {
                _extraSchools = cached;
                changed = true;
            }
        } catch (_) {}
        try {
            const cachedDel = JSON.parse(localStorage.getItem(LS_DELETED_KEY) || '{}');
            if (cachedDel && typeof cachedDel === 'object' && !Array.isArray(cachedDel)) {
                _deletedSchoolsMap = cachedDel;
                changed = true;
            }
        } catch (_) {}
        if (changed) {
            mergeIntoSchoolArrays();
        }
    }

    function initFirebaseSync() {
        hydrateFromCache();
        const fbDb = getFirebaseDb();
        if (!fbDb) return;
        try {
            fbDb.ref(FB_NODE).on('value', (snapshot) => {
                applyExtraSnapshot(snapshot);
            }, (err) => {
                console.warn('schools_extra listener warning:', err);
            });
        } catch (e) {
            console.warn('schools_extra init warning:', e);
        }
        try {
            fbDb.ref(FB_DELETED_NODE).on('value', (snapshot) => {
                applyDeletedSnapshot(snapshot);
            }, (err) => {
                console.warn('schools_deleted listener warning:', err);
            });
        } catch (e) {
            console.warn('schools_deleted init warning:', e);
        }
        // تحميل طلبات المدراء في صفحة الإدارة فقط
        if (document.getElementById('schools-requests-table-wrap') || document.getElementById('schools-mgr-requests-count')) {
            try {
                fbDb.ref(FB_REQUESTS_NODE).on('value', (snapshot) => {
                    const reqs = [];
                    if (snapshot && typeof snapshot.forEach === 'function') {
                        snapshot.forEach(child => {
                            const val = child.val();
                            if (val && val.schoolName) {
                                reqs.push({
                                    _fbKey: child.key,
                                    schoolName: cleanSchoolName(val.schoolName),
                                    principalName: cleanSchoolName(val.principalName || ''),
                                    schoolType: String(val.schoolType || '').trim(),
                                    sector: String(val.sector || '').trim(),
                                    principalPhone: String(val.principalPhone || '').trim(),
                                    submittedAt: val.submittedAt || ''
                                });
                            }
                        });
                    }
                    _schoolRequests = reqs;
                    renderSchoolRequestsSection();
                }, (err) => {
                    console.warn('school_add_requests listener warning:', err);
                });
            } catch (e) {
                console.warn('school_add_requests init warning:', e);
            }
        }
    }

    window.ensureExtraSchoolsLoaded = async function () {
        if (_loadedExtraFromFirebase && _loadedDeletedFromFirebase) return _extraSchools;
        const fbDb = getFirebaseDb();
        if (!fbDb) return _extraSchools;
        if (!_loadPromise) {
            _loadPromise = Promise.all([
                fbDb.ref(FB_NODE).once('value').then(snap => applyExtraSnapshot(snap)).catch(err => {
                    console.warn('ensureExtraSchoolsLoaded extra warning:', err);
                }),
                fbDb.ref(FB_DELETED_NODE).once('value').then(snap => applyDeletedSnapshot(snap)).catch(err => {
                    console.warn('ensureExtraSchoolsLoaded deleted warning:', err);
                })
            ]).then(() => _extraSchools);
        }
        return _loadPromise;
    };

    function getAllSchools() {
        const targets = getTargetSchoolArrays();
        if (targets.length > 0) return targets[0];
        return getActiveBaseSchools().concat(_extraSchools);
    }

    function getSchoolUniqueId(s) {
        if (s._source === 'extra' && s._fbKey) return 'extra:' + s._fbKey;
        return 'base:' + cleanSchoolCode(s.code) + ':' + normLooseName(s.name) + ':' + String(s.sector || '').trim();
    }

    // كشف المدارس المكررة (بالكود أو بالاسم في نفس القطاع أو في قطاع آخر)
    function analyzeDuplicates(taggedSchools) {
        const byCode = {};
        const byNameSector = {};
        const byNameAny = {};

        taggedSchools.forEach(s => {
            const c = cleanSchoolCode(s.code);
            const n = normLooseName(s.name);
            const sec = String(s.sector || '').trim();
            if (c) (byCode[c] = byCode[c] || []).push(s);
            if (n && sec) (byNameSector[sec + '|' + n] = byNameSector[sec + '|' + n] || []).push(s);
            if (n) (byNameAny[n] = byNameAny[n] || []).push(s);
        });

        const dupInfoById = {};
        const dupList = [];

        taggedSchools.forEach(s => {
            const id = getSchoolUniqueId(s);
            const c = cleanSchoolCode(s.code);
            const n = normLooseName(s.name);
            const sec = String(s.sector || '').trim();
            const reasons = [];

            if (c && byCode[c] && byCode[c].length > 1) {
                reasons.push('كود مكرر');
            }
            if (n && sec && byNameSector[sec + '|' + n] && byNameSector[sec + '|' + n].length > 1) {
                reasons.push('اسم مكرر في نفس القطاع');
            } else if (n && byNameAny[n] && byNameAny[n].length > 1) {
                reasons.push('اسم مكرر في قطاع آخر');
            }

            if (reasons.length > 0) {
                dupInfoById[id] = reasons;
                dupList.push({ ...s, _dupReasons: reasons });
            }
        });

        // ترتيب المكررة بحيث تظهر المجموعات المتطابقة بجانب بعضها
        dupList.sort((a, b) => {
            const ka = normLooseName(a.name) + '|' + cleanSchoolCode(a.code);
            const kb = normLooseName(b.name) + '|' + cleanSchoolCode(b.code);
            return ka.localeCompare(kb, 'ar');
        });

        return { dupInfoById, dupList };
    }

    window.getDuplicateSchoolsReport = function () {
        return analyzeDuplicates(getAllTaggedActiveSchools()).dupList;
    };

    function findExistingSchool(code, name, sector) {
        const all = getAllSchools();
        const nc = cleanSchoolCode(code);
        const nn = normSchoolCompare(name);
        const ns = String(sector || '').trim();
        let nameMatch = null;

        for (let i = 0; i < all.length; i++) {
            const s = all[i];
            if (!s) continue;
            if (nc && cleanSchoolCode(s.code) === nc) {
                return { type: 'code_exists', existing: s };
            }
            if (nn && ns && String(s.sector || '').trim() === ns && normSchoolCompare(s.name) === nn && !nameMatch) {
                nameMatch = s;
            }
        }
        if (nameMatch) {
            return { type: 'name_exists', existing: nameMatch };
        }
        return null;
    }

    function showSchoolsAlert(html, type) {
        const el = document.getElementById('schools-mgr-alert');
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

    // اقتراح كود مدرسة جديد غير مستخدم تلقائياً (A للمدارس الابتدائية، B للمتوسطة والثانوية والإعدادية)
    window.suggestNextSchoolCode = function () {
        const listEl = document.getElementById('schools-mgr-list');
        const codeEl = document.getElementById('schools-mgr-code');
        const listType = listEl ? listEl.value : '1';
        const prefix = listType === '2' ? 'B' : 'A';
        const all = captureBaseSchools().concat(_extraSchools);
        let maxNum = 0;
        const re = new RegExp('^' + prefix + '(\\d+)$');

        all.forEach(s => {
            if (!s || !s.code) return;
            const m = cleanSchoolCode(s.code).match(re);
            if (m) {
                const n = parseInt(m[1], 10);
                if (n > maxNum) maxNum = n;
            }
        });

        const nextCode = prefix + String(maxNum + 1).padStart(3, '0');
        if (codeEl) codeEl.value = nextCode;
        return nextCode;
    };

    window.verifyNewSchool = async function () {
        const sector = (document.getElementById('schools-mgr-sector')?.value || '').trim();
        const code = cleanSchoolCode(document.getElementById('schools-mgr-code')?.value || '');
        const name = cleanSchoolName(document.getElementById('schools-mgr-name')?.value || '');

        if (!sector && !code && !name) {
            showSchoolsAlert('يرجى إدخال القطاع وكود المدرسة واسمها للتحقق.', 'error');
            return;
        }
        if (code && !/^[A-Z0-9-]{2,12}$/.test(code)) {
            showSchoolsAlert('❌ صيغة كود المدرسة غير صالحة (استخدم حروفاً إنجليزية وأرقاماً فقط، مثال: A650 أو B350).', 'error');
            return;
        }

        await window.ensureExtraSchoolsLoaded();
        const dup = findExistingSchool(code, name, sector);
        if (dup) {
            if (dup.type === 'code_exists') {
                showSchoolsAlert(`⚠️ الكود <b>${escapeHtml(code)}</b> مستخدم مسبقاً للمدرسة: <b>${escapeHtml(dup.existing.name)}</b> (قطاع ${escapeHtml(dup.existing.sector)}).`, 'warn');
            } else {
                showSchoolsAlert(`⚠️ المدرسة <b>${escapeHtml(name)}</b> موجودة مسبقاً في قطاع <b>${escapeHtml(sector)}</b> بالكود <b>${escapeHtml(dup.existing.code)}</b>.`, 'warn');
            }
        } else {
            showSchoolsAlert(`✅ غير موجودة سابقاً — يمكن إضافة المدرسة <b>${escapeHtml(name || '(بدون اسم)')}</b> بالكود <b>${escapeHtml(code || '(بدون كود)')}</b> في قطاع <b>${escapeHtml(sector || '(غير محدد)')}</b>.`, 'success');
        }
    };

    window.addNewSchoolFromAdmin = async function () {
        const sectorEl = document.getElementById('schools-mgr-sector');
        const listEl = document.getElementById('schools-mgr-list');
        const codeEl = document.getElementById('schools-mgr-code');
        const nameEl = document.getElementById('schools-mgr-name');
        const btn = document.getElementById('schools-mgr-add-btn');
        if (!sectorEl || !listEl || !codeEl || !nameEl) return;

        const sector = sectorEl.value.trim();
        const listType = listEl.value.trim() || '1';
        const code = cleanSchoolCode(codeEl.value);
        const name = cleanSchoolName(nameEl.value);

        if (!sector || !code || !name) {
            showSchoolsAlert('يرجى اختيار القطاع وإدخال كود المدرسة واسمها.', 'error');
            return;
        }
        if (!/^[A-Z0-9-]{2,12}$/.test(code)) {
            showSchoolsAlert('❌ كود المدرسة يجب أن يحتوي على حروف إنجليزية وأرقام فقط بدون مسافات (مثال: A650 أو B350).', 'error');
            return;
        }

        await window.ensureExtraSchoolsLoaded();
        const dup = findExistingSchool(code, name, sector);
        if (dup) {
            if (dup.type === 'code_exists') {
                showSchoolsAlert(`⚠️ لم تتم الإضافة (مكرر) — الكود <b>${escapeHtml(code)}</b> مستخدم مسبقاً للمدرسة: <b>${escapeHtml(dup.existing.name)}</b> (قطاع ${escapeHtml(dup.existing.sector)}).`, 'warn');
            } else {
                showSchoolsAlert(`⚠️ لم تتم الإضافة (مكرر) — المدرسة <b>${escapeHtml(name)}</b> موجودة مسبقاً في قطاع <b>${escapeHtml(sector)}</b> بالكود <b>${escapeHtml(dup.existing.code)}</b>.`, 'warn');
            }
            return;
        }

        const fbDb = getFirebaseDb();
        if (!fbDb) {
            showSchoolsAlert('تعذر الاتصال بقاعدة البيانات Firebase.', 'error');
            return;
        }

        if (btn) { btn.disabled = true; btn.textContent = '⏳ جاري الحفظ...'; }
        try {
            await fbDb.ref(FB_NODE).push({
                code: code,
                name: name,
                sector: sector,
                list: listType,
                addedAt: new Date().toISOString()
            });
            if (_activeRequestFbKey) {
                try {
                    await fbDb.ref(`${FB_REQUESTS_NODE}/${_activeRequestFbKey}`).remove();
                } catch (_) {}
                _activeRequestFbKey = '';
            }
            codeEl.value = '';
            nameEl.value = '';
            const stageLabel = listType === '1' ? 'ابتدائية' : 'متوسطة / ثانوية / إعدادية';
            showSchoolsAlert(`✅ تمت إضافة المدرسة بنجاح وتفعيلها فوراً في التطبيق: <b>${escapeHtml(name)}</b> — الكود <b>${escapeHtml(code)}</b> (قطاع ${escapeHtml(sector)} - ${stageLabel}).`, 'success');
        } catch (err) {
            console.error('addNewSchoolFromAdmin error:', err);
            showSchoolsAlert('❌ تعذر الحفظ في Firebase: ' + escapeHtml(err && err.message ? err.message : err), 'error');
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = '➕ إضافة المدرسة'; }
        }
    };

    window.deleteSchoolFromAdmin = async function (source, fbKeyOrCode, name, code, sector, listType) {
        const cleanCode = cleanSchoolCode(code || fbKeyOrCode);
        const cleanName = cleanSchoolName(name || '');
        const cleanSector = String(sector || '').trim();
        const sourceLabel = source === 'extra' ? 'المضافة من الإدارة' : 'القائمة الأساسية';

        const confirmMsg = `هل أنت متأكد من حذف المدرسة:\n"${cleanName}" (${cleanCode})\nالقطاع: ${cleanSector || 'غير محدد'} — [${sourceLabel}]؟\n\nسيتم إزالتها فوراً من قوائم الطلبة والإدارة والمدراء.`;
        if (!confirm(confirmMsg)) return;

        const fbDb = getFirebaseDb();
        if (!fbDb) {
            showSchoolsAlert('تعذر الاتصال بقاعدة البيانات Firebase.', 'error');
            return;
        }

        try {
            if (source === 'extra' && fbKeyOrCode) {
                await fbDb.ref(`${FB_NODE}/${fbKeyOrCode}`).remove();
            } else {
                const safeKey = safeFirebaseKey(cleanCode);
                if (!safeKey) return;
                await fbDb.ref(`${FB_DELETED_NODE}/${safeKey}`).set({
                    code: cleanCode,
                    name: cleanName,
                    sector: cleanSector,
                    list: String(listType || '1'),
                    deletedAt: new Date().toISOString()
                });
            }
            showSchoolsAlert(`🗑️ تم حذف المدرسة <b>${escapeHtml(cleanName)}</b> (${escapeHtml(cleanCode)}) بنجاح وتحديث القوائم فوراً.`, 'warn');
        } catch (err) {
            showSchoolsAlert('❌ تعذر الحذف: ' + escapeHtml(err && err.message ? err.message : err), 'error');
        }
    };

    window.deleteExtraSchool = async function (fbKey, name, code) {
        return window.deleteSchoolFromAdmin('extra', fbKey, name, code, '', '1');
    };

    window.restoreDeletedSchool = async function (code, name) {
        const cleanCode = cleanSchoolCode(code);
        if (!cleanCode) return;
        if (!confirm(`هل تريد استعادة المدرسة المحذوفة "${name}" (${cleanCode}) إلى القوائم؟`)) return;
        const fbDb = getFirebaseDb();
        if (!fbDb) {
            showSchoolsAlert('تعذر الاتصال بقاعدة البيانات Firebase.', 'error');
            return;
        }
        try {
            const safeKey = safeFirebaseKey(cleanCode);
            await fbDb.ref(`${FB_DELETED_NODE}/${safeKey}`).remove();
            showSchoolsAlert(`♻️ تمت استعادة المدرسة <b>${escapeHtml(name)}</b> (${escapeHtml(cleanCode)}) بنجاح.`, 'success');
        } catch (err) {
            showSchoolsAlert('❌ تعذر الاستعادة: ' + escapeHtml(err && err.message ? err.message : err), 'error');
        }
    };

    window.setSchoolsManagerView = function (view) {
        _activeView = view || 'extra';
        document.querySelectorAll('[data-schools-tab]').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-schools-tab') === _activeView);
        });
        const mainTableWrap = document.getElementById('schools-main-table-wrap');
        const reqTableWrap = document.getElementById('schools-requests-table-wrap');
        const isReq = _activeView === 'requests';
        if (mainTableWrap) mainTableWrap.style.display = isReq ? 'none' : '';
        if (reqTableWrap) reqTableWrap.style.display = isReq ? '' : 'none';
        if (isReq) {
            renderSchoolRequestsSection();
        } else {
            renderSchoolsList();
        }
    };

    function analyzeSchoolRequests() {
        // ترتيب زمني (الأقدم أولاً) بحيث يُحتفظ بالطلب الأول ويُرفض أي تكرار لاحق
        const ordered = _schoolRequests.slice().sort((a, b) => {
            return String(a.submittedAt || '').localeCompare(String(b.submittedAt || ''));
        });

        const seenPhones = new Map();
        const seenSchoolSector = new Map();
        const rejectionByKey = {};

        ordered.forEach(r => {
            const reasons = [];
            const phone = normalizePhoneNumber(r.principalPhone || r._fbKey || '');
            const schoolKey = String(r.sector || '').trim() + '|' + normSchoolCompare(r.schoolName);

            const existingInDb = findExistingSchool('', r.schoolName, r.sector);
            if (existingInDb) {
                reasons.push(`موجودة مسبقاً في القاعدة (${existingInDb.existing.code})`);
            }
            if (phone && seenPhones.has(phone)) {
                reasons.push(`رقم الهاتف مكرر مع طلب سابق (${seenPhones.get(phone)})`);
            } else if (phone) {
                seenPhones.set(phone, r.schoolName);
            }
            if (r.sector && normSchoolCompare(r.schoolName) && seenSchoolSector.has(schoolKey)) {
                reasons.push('اسم المدرسة مكرر في طلب سابق');
            } else if (r.sector && normSchoolCompare(r.schoolName)) {
                seenSchoolSector.set(schoolKey, r._fbKey);
            }

            if (reasons.length > 0) {
                rejectionByKey[r._fbKey] = reasons;
            }
        });

        return rejectionByKey;
    }

    window.fillFormFromSchoolRequest = function (fbKey) {
        const req = _schoolRequests.find(r => r._fbKey === fbKey);
        if (!req) return;

        // رفض تلقائي لأي طلب مكرر حتى عن طريق الأدمن
        const rejections = analyzeSchoolRequests();
        if (rejections[fbKey] && rejections[fbKey].length > 0) {
            showSchoolsAlert(`⛔ تم رفض طلب المدرسة <b>${escapeHtml(req.schoolName)}</b> تلقائياً بسبب التكرار (${escapeHtml(rejections[fbKey].join(' • '))}) — لا يمكن قبول أو تعبئة الطلبات المكررة حتى من قِبل الإدارة.`, 'error');
            return;
        }

        const sectorEl = document.getElementById('schools-mgr-sector');
        const listEl = document.getElementById('schools-mgr-list');
        const nameEl = document.getElementById('schools-mgr-name');
        const codeEl = document.getElementById('schools-mgr-code');

        if (sectorEl) sectorEl.value = req.sector || '';
        if (listEl) listEl.value = req.schoolType === 'ابتدائي' ? '1' : '2';
        if (nameEl) nameEl.value = req.schoolName || '';
        if (codeEl) codeEl.value = '';
        _activeRequestFbKey = fbKey;

        showSchoolsAlert(`✏️ تم تعبئة بيانات طلب المدرسة <b>${escapeHtml(req.schoolName)}</b> (المدير: ${escapeHtml(req.principalName)} — ${escapeHtml(req.principalPhone)}). أدخل الكود أو اضغط «✨ كود تلقائي» ثم «➕ إضافة المدرسة».`, 'success');
        const card = document.getElementById('admin-schools-manager-card');
        if (card && typeof card.scrollIntoView === 'function') {
            card.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    };

    window.deleteSchoolRequest = async function (fbKey, schoolName) {
        if (!fbKey) return;
        if (!confirm(`هل أنت متأكد من حذف طلب المدرسة "${schoolName}"؟`)) return;
        const fbDb = getFirebaseDb();
        if (!fbDb) return;
        try {
            await fbDb.ref(`${FB_REQUESTS_NODE}/${fbKey}`).remove();
            if (_activeRequestFbKey === fbKey) _activeRequestFbKey = '';
            showSchoolsAlert(`🗑️ تم حذف طلب المدرسة <b>${escapeHtml(schoolName)}</b>.`, 'warn');
        } catch (err) {
            showSchoolsAlert('❌ تعذر حذف الطلب: ' + escapeHtml(err && err.message ? err.message : err), 'error');
        }
    };

    function formatRequestDate(iso) {
        if (!iso) return '—';
        try {
            const d = new Date(iso);
            if (isNaN(d.getTime())) return '—';
            return d.toLocaleDateString('ar-IQ', { year: 'numeric', month: '2-digit', day: '2-digit' }) + ' ' +
                d.toLocaleTimeString('ar-IQ', { hour: '2-digit', minute: '2-digit' });
        } catch (_) {
            return '—';
        }
    }

    function renderSchoolRequestsSection() {
        bindDelegatedEvents();
        const countEl = document.getElementById('schools-mgr-requests-count');
        const pillEl = document.getElementById('schools-tab-requests-count');
        const tbody = document.getElementById('schools-requests-tbody');
        const searchEl = document.getElementById('schools-mgr-search');

        if (countEl) countEl.textContent = _schoolRequests.length.toLocaleString('en-US');
        if (pillEl) pillEl.textContent = _schoolRequests.length.toLocaleString('en-US');
        if (!tbody) return;

        const q = (searchEl ? searchEl.value : '').trim();
        const normQ = normArabic(q);

        const rows = _schoolRequests.slice().reverse().filter(r => {
            if (!q) return true;
            return normArabic(r.schoolName).includes(normQ) ||
                normArabic(r.principalName).includes(normQ) ||
                normArabic(r.sector).includes(normQ) ||
                normArabic(r.schoolType).includes(normQ) ||
                String(r.principalPhone || '').includes(toAsciiDigits(q));
        });

        if (rows.length === 0) {
            tbody.innerHTML = `<tr><td colspan="7" style="text-align:center; color:#777; padding:1.2rem;">${
                q ? 'لا توجد طلبات مطابقة للبحث.' : 'لا توجد طلبات واردة من مديري المدارس حالياً.'
            }</td></tr>`;
            return;
        }

        const rejections = analyzeSchoolRequests();
        tbody.innerHTML = rows.map((r, idx) => {
            const rejReasons = rejections[r._fbKey] || [];
            const isRejected = rejReasons.length > 0;
            const rejBadge = isRejected
                ? `<div style="margin-top:0.25rem;"><span class="badge-dup">⛔ مرفوض (مكرر): ${escapeHtml(rejReasons.join(' • '))}</span></div>`
                : '';
            const actionButtons = isRejected
                ? `<span class="badge-dup" style="margin-left:0.25rem;">⛔ مرفوض</span>
                   <button type="button" class="btn btn-red" style="padding:0.25rem 0.55rem; font-size:0.78rem;"
                        data-action="delete-request"
                        data-key="${escapeHtml(r._fbKey)}"
                        data-name="${escapeHtml(r.schoolName)}">🗑️ حذف</button>`
                : `<button type="button" class="btn btn-blue" style="padding:0.25rem 0.55rem; font-size:0.78rem;"
                        data-action="fill-request"
                        data-key="${escapeHtml(r._fbKey)}">✏️ تعبئة</button>
                   <button type="button" class="btn btn-red" style="padding:0.25rem 0.55rem; font-size:0.78rem;"
                        data-action="delete-request"
                        data-key="${escapeHtml(r._fbKey)}"
                        data-name="${escapeHtml(r.schoolName)}">🗑️</button>`;

            return `<tr class="${isRejected ? 'row-duplicate' : ''}">
                <td style="text-align:center;">${idx + 1}</td>
                <td style="font-weight:700; color:#1a2a6c;">
                    ${escapeHtml(r.schoolName)}
                    ${rejBadge}
                </td>
                <td>${escapeHtml(r.principalName)}</td>
                <td style="text-align:center;"><span class="badge-base">${escapeHtml(r.schoolType)}</span></td>
                <td style="text-align:center;">${escapeHtml(r.sector)}</td>
                <td style="direction:ltr; text-align:center; font-weight:700;">
                    <a href="tel:${escapeHtml(r.principalPhone)}" style="color:#005b96; text-decoration:none;">${escapeHtml(r.principalPhone)}</a>
                    <div style="font-size:0.72rem; color:#64748b; direction:rtl;">${escapeHtml(formatRequestDate(r.submittedAt))}</div>
                </td>
                <td style="text-align:center;">
                    <div style="display:flex; gap:0.3rem; justify-content:center; align-items:center; flex-wrap:wrap;">
                        ${actionButtons}
                    </div>
                </td>
            </tr>`;
        }).join('');
    }

    function handleActionButtonClick(e) {
        const delBtn = e.target.closest('[data-action="delete-school"]');
        if (delBtn) {
            window.deleteSchoolFromAdmin(
                delBtn.getAttribute('data-source'),
                delBtn.getAttribute('data-key'),
                delBtn.getAttribute('data-name'),
                delBtn.getAttribute('data-code'),
                delBtn.getAttribute('data-sector'),
                delBtn.getAttribute('data-list')
            );
            return;
        }
        const restoreBtn = e.target.closest('[data-action="restore-school"]');
        if (restoreBtn) {
            window.restoreDeletedSchool(
                restoreBtn.getAttribute('data-code'),
                restoreBtn.getAttribute('data-name')
            );
            return;
        }
        const fillReqBtn = e.target.closest('[data-action="fill-request"]');
        if (fillReqBtn) {
            window.fillFormFromSchoolRequest(fillReqBtn.getAttribute('data-key'));
            return;
        }
        const delReqBtn = e.target.closest('[data-action="delete-request"]');
        if (delReqBtn) {
            window.deleteSchoolRequest(
                delReqBtn.getAttribute('data-key'),
                delReqBtn.getAttribute('data-name')
            );
        }
    }

    function bindDelegatedEvents() {
        const tbody = document.getElementById('schools-mgr-tbody');
        if (tbody && !tbody._schoolsBound) {
            tbody.addEventListener('click', handleActionButtonClick);
            tbody._schoolsBound = true;
        }
        const reqTbody = document.getElementById('schools-requests-tbody');
        if (reqTbody && !reqTbody._schoolsBound) {
            reqTbody.addEventListener('click', handleActionButtonClick);
            reqTbody._schoolsBound = true;
        }
        const sidebarList = document.getElementById('sidebar-schools-list');
        if (sidebarList && !sidebarList._schoolsBound) {
            sidebarList.addEventListener('click', handleActionButtonClick);
            sidebarList._schoolsBound = true;
        }
    }

    function renderSchoolsList() {
        bindDelegatedEvents();

        const tbody = document.getElementById('schools-mgr-tbody');
        const extraCountEl = document.getElementById('schools-mgr-extra-count');
        const totalCountEl = document.getElementById('schools-mgr-total-count');
        const dupCountEl = document.getElementById('schools-mgr-dup-count');
        const deletedCountEl = document.getElementById('schools-mgr-deleted-count');
        const searchEl = document.getElementById('schools-mgr-search');
        const searchAllEl = document.getElementById('schools-mgr-search-all');

        const allTagged = getAllTaggedActiveSchools();
        const extraList = _extraSchools;
        const deletedList = Object.values(_deletedSchoolsMap);
        const { dupInfoById, dupList } = analyzeDuplicates(allTagged);

        if (extraCountEl) extraCountEl.textContent = extraList.length.toLocaleString('en-US');
        if (totalCountEl) totalCountEl.textContent = allTagged.length.toLocaleString('en-US');
        if (dupCountEl) dupCountEl.textContent = dupList.length.toLocaleString('en-US');
        if (deletedCountEl) deletedCountEl.textContent = deletedList.length.toLocaleString('en-US');

        if (!tbody) return;

        const q = (searchEl ? searchEl.value : '').trim();
        const searchAll = Boolean(searchAllEl && searchAllEl.checked);
        const normQ = normArabic(q);
        const normQCode = cleanSchoolCode(q);

        const matchesQuery = (s) => {
            if (!q) return true;
            return (normQ && (normArabic(s.name).includes(normQ) || normArabic(s.sector).includes(normQ))) ||
                (normQCode && cleanSchoolCode(s.code).includes(normQCode));
        };

        if (_activeView === 'deleted') {
            const rows = deletedList.slice().reverse().filter(matchesQuery);
            if (rows.length === 0) {
                tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:#777; padding:1.2rem;">${
                    q ? 'لا توجد مدارس محذوفة مطابقة للبحث.' : 'لا توجد مدارس محذوفة من القائمة الأساسية.'
                }</td></tr>`;
                return;
            }
            tbody.innerHTML = rows.map((s, idx) => {
                const stageLabel = String(s.list) === '1' ? 'ابتدائية' : 'متوسطة/ثانوية/إعدادية';
                return `<tr>
                    <td style="text-align:center;">${idx + 1}</td>
                    <td style="direction:ltr; text-align:center; font-weight:bold; color:#888; text-decoration:line-through;">${escapeHtml(s.code)}</td>
                    <td style="color:#666;">${escapeHtml(s.name)}</td>
                    <td style="text-align:center;">${escapeHtml(s.sector)}</td>
                    <td style="text-align:center; font-size:0.85rem;">${stageLabel}</td>
                    <td style="text-align:center;">
                        <button type="button" class="btn btn-green" style="padding:0.25rem 0.6rem; font-size:0.8rem;"
                            data-action="restore-school"
                            data-code="${escapeHtml(s.code)}"
                            data-name="${escapeHtml(s.name)}">♻️ استعادة</button>
                    </td>
                </tr>`;
            }).join('');
            return;
        }

        let rowsToShow = [];
        if (_activeView === 'duplicates') {
            rowsToShow = dupList.filter(matchesQuery);
        } else if (_activeView === 'all' || (searchAll && q.length >= 2)) {
            rowsToShow = allTagged.filter(matchesQuery).slice(0, 200);
        } else {
            rowsToShow = _extraSchools.slice().reverse().map(x => ({ ...x, _source: 'extra' })).filter(matchesQuery);
        }

        if (rowsToShow.length === 0) {
            let emptyMsg = 'لا توجد مدارس مضافة من لوحة التحكم بعد.';
            if (_activeView === 'duplicates') {
                emptyMsg = q ? 'لا توجد مدارس مكررة مطابقة للبحث.' : '✅ لا توجد مدارس مكررة حالياً في قاعدة البيانات.';
            } else if (q) {
                emptyMsg = 'لا توجد مدارس مطابقة للبحث.';
            }
            tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; color:#777; padding:1.2rem;">${emptyMsg}</td></tr>`;
            return;
        }

        tbody.innerHTML = rowsToShow.map((s, idx) => {
            const stageLabel = String(s.list) === '1' ? 'ابتدائية' : 'متوسطة/ثانوية/إعدادية';
            const id = getSchoolUniqueId(s);
            const dupReasons = s._dupReasons || dupInfoById[id] || [];
            const dupBadge = dupReasons.length > 0
                ? `<div style="margin-top:0.2rem;"><span class="badge-dup">⚠️ ${escapeHtml(dupReasons.join(' • '))}</span></div>`
                : '';
            const sourceBadge = s._source === 'extra'
                ? `<span class="badge-extra">مضافة</span>`
                : `<span class="badge-base">أساسية</span>`;
            const deleteBtn = `<button type="button" class="btn btn-red" style="padding:0.25rem 0.6rem; font-size:0.8rem;"
                data-action="delete-school"
                data-source="${s._source}"
                data-key="${escapeHtml(s._source === 'extra' ? s._fbKey : s.code)}"
                data-name="${escapeHtml(s.name)}"
                data-code="${escapeHtml(s.code)}"
                data-sector="${escapeHtml(s.sector)}"
                data-list="${escapeHtml(s.list)}">🗑️ حذف</button>`;

            return `<tr class="${dupReasons.length > 0 ? 'row-duplicate' : ''}">
                <td style="text-align:center;">${idx + 1}</td>
                <td style="direction:ltr; text-align:center; font-weight:bold; color:#0d47a1;">${escapeHtml(s.code)}</td>
                <td>
                    <div style="display:flex; align-items:center; gap:0.4rem; flex-wrap:wrap;">
                        <span>${escapeHtml(s.name)}</span>
                        ${sourceBadge}
                    </div>
                    ${dupBadge}
                </td>
                <td style="text-align:center;">${escapeHtml(s.sector)}</td>
                <td style="text-align:center; font-size:0.85rem;">${stageLabel}</td>
                <td style="text-align:center;">${deleteBtn}</td>
            </tr>`;
        }).join('');
    }

    function renderAllSchoolsSidebar() {
        bindDelegatedEvents();

        const listEl = document.getElementById('sidebar-schools-list');
        if (!listEl) return;

        const countBadge = document.getElementById('sidebar-schools-count');
        const footerSummary = document.getElementById('sidebar-schools-summary');
        const searchEl = document.getElementById('sidebar-schools-search');
        const sectorEl = document.getElementById('sidebar-schools-sector');
        const stageEl = document.getElementById('sidebar-schools-stage');
        const dupOnlyEl = document.getElementById('sidebar-schools-dup-only');

        const allTagged = getAllTaggedActiveSchools();
        const { dupInfoById } = analyzeDuplicates(allTagged);

        const q = (searchEl ? searchEl.value : '').trim();
        const normQ = normArabic(q);
        const normQCode = cleanSchoolCode(q);
        const selectedSector = sectorEl ? sectorEl.value.trim() : '';
        const selectedStage = stageEl ? stageEl.value.trim() : '';
        const dupOnly = Boolean(dupOnlyEl && dupOnlyEl.checked);

        const filtered = allTagged.filter(s => {
            if (selectedSector && s.sector !== selectedSector) return false;
            if (selectedStage && String(s.list) !== selectedStage) return false;
            if (dupOnly && !dupInfoById[getSchoolUniqueId(s)]) return false;
            if (q) {
                const matchName = normQ && (normArabic(s.name).includes(normQ) || normArabic(s.sector).includes(normQ));
                const matchCode = normQCode && cleanSchoolCode(s.code).includes(normQCode);
                if (!matchName && !matchCode) return false;
            }
            return true;
        });

        if (countBadge) countBadge.textContent = allTagged.length.toLocaleString('en-US');
        if (footerSummary) {
            footerSummary.textContent = `عرض ${filtered.length.toLocaleString('en-US')} من أصل ${allTagged.length.toLocaleString('en-US')} مدرسة`;
        }

        if (filtered.length === 0) {
            listEl.innerHTML = `<div class="sidebar-empty">${
                dupOnly ? '✅ لا توجد مدارس مكررة مطابقة للفلتر.' : 'لا توجد مدارس مطابقة للبحث.'
            }</div>`;
            return;
        }

        const htmlParts = new Array(filtered.length);
        for (let i = 0; i < filtered.length; i++) {
            const s = filtered[i];
            const id = getSchoolUniqueId(s);
            const dupReasons = dupInfoById[id] || [];
            const stageShort = String(s.list) === '1' ? 'ابتدائية' : 'متوسطة/ثانوية';
            const dupHtml = dupReasons.length > 0
                ? `<div class="sidebar-dup-tag">⚠️ ${escapeHtml(dupReasons.join(' • '))}</div>`
                : '';
            const sourceTag = s._source === 'extra'
                ? '<span class="badge-extra">مضافة</span>'
                : '<span class="badge-base">أساسية</span>';

            htmlParts[i] = `<div class="sidebar-school-item${dupReasons.length > 0 ? ' is-dup' : ''}">
                <div class="sidebar-school-info">
                    <div class="sidebar-school-top">
                        <span class="sidebar-school-code">${escapeHtml(s.code)}</span>
                        ${sourceTag}
                        <span class="sidebar-school-sector">${escapeHtml(s.sector)}</span>
                        <span class="sidebar-school-stage">${stageShort}</span>
                    </div>
                    <div class="sidebar-school-name">${escapeHtml(s.name)}</div>
                    ${dupHtml}
                </div>
                <button type="button" class="btn-icon-delete" title="حذف المدرسة"
                    data-action="delete-school"
                    data-source="${s._source}"
                    data-key="${escapeHtml(s._source === 'extra' ? s._fbKey : s.code)}"
                    data-name="${escapeHtml(s.name)}"
                    data-code="${escapeHtml(s.code)}"
                    data-sector="${escapeHtml(s.sector)}"
                    data-list="${escapeHtml(s.list)}">🗑️</button>
            </div>`;
        }
        listEl.innerHTML = htmlParts.join('');
    }

    const VALID_SECTORS = [
        'السماوة', 'الخضر', 'الرميثة', 'الوركاء', 'السوير',
        'الكرامة', 'الهلال', 'المجد', 'النجمي', 'السلمان'
    ];
    let _pendingExcelAnalysis = null;
    let _pendingExcelFileName = '';

    function resolveSectorName(raw) {
        const cleaned = normArabic(raw);
        if (!cleaned) return '';
        for (let i = 0; i < VALID_SECTORS.length; i++) {
            const s = VALID_SECTORS[i];
            if (normArabic(s) === cleaned) return s;
        }
        return '';
    }

    function resolveStageList(raw, codeFallback, defaultList) {
        const str = toAsciiDigits(String(raw || '')).trim();
        const norm = normArabic(str);
        if (str === '1' || norm.includes('ابتدائ') || norm.includes('روض') || norm.includes('اطفال') || norm.includes('قائمه 1')) {
            return '1';
        }
        if (str === '2' || norm.includes('متوسط') || norm.includes('ثانوي') || norm.includes('اعداد') || norm.includes('معهد') || norm.includes('مهن') || norm.includes('قائمه 2')) {
            return '2';
        }
        const cc = cleanSchoolCode(codeFallback);
        if (cc.startsWith('B')) return '2';
        if (cc.startsWith('A')) return '1';
        return defaultList === '2' ? '2' : '1';
    }

    function isLikelyHeaderRow(row) {
        const joined = row.map(c => normArabic(c)).join(' ');
        const hasCodeWord = /(كود|رمز|code|الرمز|الكود)/.test(joined);
        const hasNameWord = /(اسم|مدرسه|المدرسه|name|school)/.test(joined);
        const hasSectorWord = /(قطاع|منطقه|القطاع|المنطقه|sector)/.test(joined);
        return (hasCodeWord && hasNameWord) || (hasNameWord && hasSectorWord);
    }

    function detectHeaderColumns(headerRow) {
        const map = { code: -1, name: -1, sector: -1, list: -1 };
        headerRow.forEach((cell, idx) => {
            const h = normArabic(cell).toLowerCase();
            if (!h) return;
            if (map.code === -1 && /(كود|رمز|code)/.test(h)) map.code = idx;
            else if (map.sector === -1 && /(قطاع|منطقه|sector)/.test(h)) map.sector = idx;
            else if (map.list === -1 && /(مرحله|نوع|قائمه|stage|list|type)/.test(h)) map.list = idx;
            else if (map.name === -1 && /(اسم|مدرسه|school|name)/.test(h)) map.name = idx;
        });
        return map;
    }

    function parseSchoolsExcelSheets(workbook) {
        const defaultSector = resolveSectorName(document.getElementById('schools-mgr-sector')?.value || '');
        const defaultList = (document.getElementById('schools-mgr-list')?.value || '1').trim();
        const parsed = [];

        workbook.SheetNames.forEach(sheetName => {
            const ws = workbook.Sheets[sheetName];
            if (!ws) return;
            const sheetRows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
            const sheetSectorFallback = resolveSectorName(sheetName) || defaultSector;

            let colMap = null;
            let startIdx = 0;

            for (let i = 0; i < Math.min(sheetRows.length, 5); i++) {
                const row = Array.isArray(sheetRows[i]) ? sheetRows[i] : [];
                if (row.every(c => String(c || '').trim() === '')) continue;
                if (isLikelyHeaderRow(row)) {
                    colMap = detectHeaderColumns(row);
                    startIdx = i + 1;
                }
                break;
            }

            for (let r = startIdx; r < sheetRows.length; r++) {
                const row = Array.isArray(sheetRows[r]) ? sheetRows[r] : [];
                if (row.every(c => String(c || '').trim() === '')) continue;

                let rawCode = '';
                let rawName = '';
                let rawSector = '';
                let rawList = '';

                if (colMap && (colMap.code !== -1 || colMap.name !== -1)) {
                    rawCode = colMap.code !== -1 ? row[colMap.code] : '';
                    rawName = colMap.name !== -1 ? row[colMap.name] : '';
                    rawSector = colMap.sector !== -1 ? row[colMap.sector] : '';
                    rawList = colMap.list !== -1 ? row[colMap.list] : '';
                } else {
                    // استنتاج الأعمدة تلقائياً بدون صف عناوين
                    const nonEmpty = row.map(c => String(c || '').trim()).filter(Boolean);
                    for (let j = 0; j < nonEmpty.length; j++) {
                        const val = nonEmpty[j];
                        const codeCandidate = cleanSchoolCode(val);
                        const secCandidate = resolveSectorName(val);
                        if (!rawCode && /^[A-Z0-9-]{2,12}$/.test(codeCandidate) && /\d/.test(codeCandidate) && !/^\d{1,2}$/.test(codeCandidate)) {
                            rawCode = val;
                        } else if (!rawSector && secCandidate) {
                            rawSector = secCandidate;
                        } else if (!rawList && (/^[12١٢]$/.test(val) || /(ابتدائ|متوسط|ثانوي|اعداد)/.test(normArabic(val)))) {
                            rawList = val;
                        } else if (!rawName && !/^\d+$/.test(toAsciiDigits(val))) {
                            rawName = val;
                        }
                    }
                }

                const code = cleanSchoolCode(rawCode);
                const name = cleanSchoolName(rawName);
                const sector = resolveSectorName(rawSector) || sheetSectorFallback;
                const list = resolveStageList(rawList, code, defaultList);

                parsed.push({
                    rowNum: r + 1,
                    sheetName,
                    code,
                    name,
                    sector,
                    rawSector: String(rawSector || '').trim(),
                    list
                });
            }
        });

        return parsed;
    }

    function analyzeSchoolsExcelItems(parsed) {
        const toAdd = [];
        const skippedDup = [];
        const invalidRows = [];
        const seenCodes = new Set();
        const seenNameSector = new Set();

        parsed.forEach(item => {
            const rowLabel = `صف ${item.rowNum}`;
            if (!item.name || !item.code) {
                invalidRows.push(`${rowLabel}: نقص في الكود أو اسم المدرسة (${escapeHtml(item.code || 'بدون كود')} / ${escapeHtml(item.name || 'بدون اسم')})`);
                return;
            }
            if (!/^[A-Z0-9-]{2,12}$/.test(item.code)) {
                invalidRows.push(`${rowLabel}: صيغة الكود غير صالحة (${escapeHtml(item.code)})`);
                return;
            }
            if (!item.sector) {
                invalidRows.push(`${rowLabel}: القطاع غير محدد أو غير معروف (${escapeHtml(item.rawSector || 'فارغ')}) — اختر القطاع من الأعلى أو أضفه في الملف`);
                return;
            }

            const existingDup = findExistingSchool(item.code, item.name, item.sector);
            if (existingDup) {
                if (existingDup.type === 'code_exists') {
                    skippedDup.push(`${rowLabel}: الكود ${escapeHtml(item.code)} موجود مسبقاً (${escapeHtml(existingDup.existing.name)})`);
                } else {
                    skippedDup.push(`${rowLabel}: المدرسة «${escapeHtml(item.name)}» موجودة مسبقاً في قطاع ${escapeHtml(item.sector)} (${escapeHtml(existingDup.existing.code)})`);
                }
                return;
            }

            const nameSectorKey = item.sector + '|' + normLooseName(item.name);
            if (seenCodes.has(item.code)) {
                skippedDup.push(`${rowLabel}: الكود ${escapeHtml(item.code)} مكرر داخل نفس الملف`);
                return;
            }
            if (seenNameSector.has(nameSectorKey)) {
                skippedDup.push(`${rowLabel}: المدرسة «${escapeHtml(item.name)}» مكررة داخل نفس الملف في قطاع ${escapeHtml(item.sector)}`);
                return;
            }

            seenCodes.add(item.code);
            seenNameSector.add(nameSectorKey);
            toAdd.push(item);
        });

        return { parsed, toAdd, skippedDup, invalidRows };
    }

    function updateSchoolsExcelUiState(fileName, analysis) {
        const infoEl = document.getElementById('schools-excel-file-info');
        const saveBtn = document.getElementById('schools-excel-save-btn');
        if (infoEl) {
            if (!fileName || !analysis) {
                infoEl.innerHTML = 'لم يتم اختيار ملف بعد.';
                infoEl.style.color = '#666';
            } else {
                infoEl.innerHTML = `📄 الملف: <b>${escapeHtml(fileName)}</b> — جاهز للإضافة: <b style="color:#1e7e34;">${analysis.toAdd.length}</b> | مكرر: <b style="color:#8d6e00;">${analysis.skippedDup.length}</b> | أخطاء: <b style="color:#c62828;">${analysis.invalidRows.length}</b>`;
                infoEl.style.color = '#1e293b';
            }
        }
        if (saveBtn) {
            if (analysis && analysis.toAdd.length > 0) {
                saveBtn.disabled = false;
                saveBtn.textContent = `📥 اعتماد وإضافة (${analysis.toAdd.length}) مدرسة من Excel`;
            } else {
                saveBtn.disabled = true;
                saveBtn.textContent = '📥 اعتماد وإضافة الجاهز من Excel';
            }
        }
    }

    window.triggerSchoolsExcelUpload = function () {
        const input = document.getElementById('schools-excel-file');
        if (input) {
            input.value = '';
            input.click();
        }
    };

    window.handleSchoolsExcelFile = async function (event) {
        const file = event && event.target && event.target.files ? event.target.files[0] : null;
        if (!file) return;

        if (typeof XLSX === 'undefined') {
            showSchoolsAlert('❌ مكتبة قراءة ملفات Excel (XLSX) غير محمّلة.', 'error');
            return;
        }

        try {
            const buffer = await file.arrayBuffer();
            const workbook = XLSX.read(new Uint8Array(buffer), { type: 'array' });
            await window.ensureExtraSchoolsLoaded();

            const parsed = parseSchoolsExcelSheets(workbook);
            const analysis = analyzeSchoolsExcelItems(parsed);

            _pendingExcelAnalysis = analysis;
            _pendingExcelFileName = file.name;
            updateSchoolsExcelUiState(file.name, analysis);

            if (parsed.length === 0) {
                showSchoolsAlert('⚠️ الملف فارغ أو لا يحتوي على صفوف بيانات صالحة.', 'warn');
                return;
            }

            let msg = `🔍 نتيجة فحص الملف <b>${escapeHtml(file.name)}</b>: جاهز للإضافة <b>${analysis.toAdd.length}</b> | مكرر <b>${analysis.skippedDup.length}</b> | أخطاء <b>${analysis.invalidRows.length}</b>`;
            if (analysis.skippedDup.length) {
                msg += `<br><br>⚠️ <b>المكررات التي سيتم تجاهلها (${analysis.skippedDup.length}):</b><br>• ${analysis.skippedDup.slice(0, 10).join('<br>• ')}${analysis.skippedDup.length > 10 ? `<br>... و ${analysis.skippedDup.length - 10} أخرى` : ''}`;
            }
            if (analysis.invalidRows.length) {
                msg += `<br><br>❌ <b>صفوف بها أخطاء (${analysis.invalidRows.length}):</b><br>• ${analysis.invalidRows.slice(0, 10).join('<br>• ')}${analysis.invalidRows.length > 10 ? `<br>... و ${analysis.invalidRows.length - 10} أخرى` : ''}`;
            }
            if (analysis.toAdd.length > 0) {
                msg += `<br><br>اضغط زر <b>«اعتماد وإضافة (${analysis.toAdd.length}) مدرسة من Excel»</b> لحفظها وتفعيلها فوراً.`;
            }
            showSchoolsAlert(msg, analysis.invalidRows.length ? 'error' : (analysis.skippedDup.length ? 'warn' : 'success'));
        } catch (err) {
            console.error('handleSchoolsExcelFile error:', err);
            _pendingExcelAnalysis = null;
            _pendingExcelFileName = '';
            updateSchoolsExcelUiState('', null);
            showSchoolsAlert('❌ تعذر قراءة ملف Excel: ' + escapeHtml(err && err.message ? err.message : err), 'error');
        }
    };

    window.saveSchoolsExcelBatch = async function () {
        if (!_pendingExcelAnalysis || !_pendingExcelAnalysis.toAdd.length) {
            showSchoolsAlert('يرجى اختيار ملف Excel يحتوي على مدارس جديدة أولاً.', 'warn');
            return;
        }

        await window.ensureExtraSchoolsLoaded();
        const freshAnalysis = analyzeSchoolsExcelItems(_pendingExcelAnalysis.parsed);
        const { toAdd, skippedDup, invalidRows } = freshAnalysis;

        if (toAdd.length === 0) {
            _pendingExcelAnalysis = null;
            _pendingExcelFileName = '';
            updateSchoolsExcelUiState('', null);
            showSchoolsAlert('⚠️ جميع المدارس في الملف أصبحت موجودة مسبقاً ولم يُضف أي سجل جديد.', 'warn');
            return;
        }

        const fbDb = getFirebaseDb();
        if (!fbDb) {
            showSchoolsAlert('تعذر الاتصال بقاعدة البيانات Firebase.', 'error');
            return;
        }

        const saveBtn = document.getElementById('schools-excel-save-btn');
        if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = '⏳ جاري الحفظ في قاعدة البيانات...'; }

        try {
            const updates = {};
            const now = new Date().toISOString();
            toAdd.forEach(item => {
                const newKey = fbDb.ref(FB_NODE).push().key;
                updates[`${FB_NODE}/${newKey}`] = {
                    code: item.code,
                    name: item.name,
                    sector: item.sector,
                    list: item.list,
                    addedAt: now
                };
            });
            await fbDb.ref().update(updates);

            const savedFileName = _pendingExcelFileName;
            _pendingExcelAnalysis = null;
            _pendingExcelFileName = '';
            updateSchoolsExcelUiState('', null);

            let msg = `✅ تمت إضافة <b>${toAdd.length}</b> مدرسة جديدة من الملف <b>${escapeHtml(savedFileName)}</b> وتفعيلها فوراً في التطبيق.`;
            if (skippedDup.length) {
                msg += `<br>⚠️ تم تجاهل <b>${skippedDup.length}</b> سجل مكرر.`;
            }
            if (invalidRows.length) {
                msg += `<br>❌ تم تخطي <b>${invalidRows.length}</b> صف لوجود خطأ في البيانات.`;
            }
            showSchoolsAlert(msg, invalidRows.length ? 'warn' : 'success');
        } catch (err) {
            console.error('saveSchoolsExcelBatch error:', err);
            showSchoolsAlert('❌ تعذر حفظ الدفعة في Firebase: ' + escapeHtml(err && err.message ? err.message : err), 'error');
            updateSchoolsExcelUiState(_pendingExcelFileName, _pendingExcelAnalysis);
        }
    };

    window.clearSchoolsExcelSelection = function () {
        _pendingExcelAnalysis = null;
        _pendingExcelFileName = '';
        const input = document.getElementById('schools-excel-file');
        if (input) input.value = '';
        updateSchoolsExcelUiState('', null);
        const alertEl = document.getElementById('schools-mgr-alert');
        if (alertEl) alertEl.style.display = 'none';
    };

    window.downloadSchoolsExcelTemplate = function () {
        if (typeof XLSX === 'undefined') {
            showSchoolsAlert('❌ مكتبة Excel غير محمّلة.', 'error');
            return;
        }
        const ws = XLSX.utils.aoa_to_sheet([
            ['الكود', 'اسم المدرسة', 'القطاع', 'المرحلة'],
            ['A901', 'مدرسة النور الابتدائية المختلطة', 'السماوة', 'ابتدائية'],
            ['B901', 'متوسطة الأمل للبنين', 'الخضر', 'متوسطة / ثانوية']
        ]);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'المدارس');
        XLSX.writeFile(wb, 'نموذج_رفع_المدارس_والاكواد.xlsx');
    };

    window.exportAllSchoolsToExcel = function () {
        if (typeof XLSX === 'undefined') {
            showSchoolsAlert('❌ مكتبة Excel غير محمّلة.', 'error');
            return;
        }
        const allTagged = getAllTaggedActiveSchools();
        const rows = [['الكود', 'اسم المدرسة', 'القطاع', 'المرحلة', 'المصدر']];
        allTagged.forEach(s => {
            rows.push([
                s.code,
                s.name,
                s.sector,
                String(s.list) === '1' ? 'ابتدائية' : 'متوسطة / ثانوية / إعدادية',
                s._source === 'extra' ? 'مضافة من الإدارة' : 'القائمة الأساسية'
            ]);
        });
        const ws = XLSX.utils.aoa_to_sheet(rows);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'جميع المدارس');
        XLSX.writeFile(wb, 'جميع_المدارس_والاكواد.xlsx');
    };

    function classifySchoolType(schoolName, schoolList) {
        const n = String(schoolName || '').trim();
        if (/روض[ةه]|رياض\s*[أإا]طفال/.test(n)) return 'رياض اطفال';
        if (/معهد/.test(n)) return 'معهد فنون';
        if (/[أإا]عدادي/.test(n)) return 'اعدادي';
        if (/ثانوي|ثاوي[ةه]/.test(n)) return 'ثانوي';
        if (/متوسط/.test(n)) return 'متوسطة';
        if (String(schoolList) === '1' || /[أإا]بتدائي/.test(n)) return 'ابتدائي';
        return 'ثانوي';
    }

    // تصدير المدارس التي تم اختيارها كخيار أول فقط إلى ملف Excel
    window.exportSelectedFirstChoiceSchoolsToExcel = async function () {
        if (typeof XLSX === 'undefined') {
            showSchoolsAlert('❌ مكتبة تصدير Excel (XLSX) غير محمّلة.', 'error');
            return;
        }
        const fbDb = getFirebaseDb();
        if (!fbDb) {
            showSchoolsAlert('❌ تعذر الاتصال بقاعدة البيانات Firebase.', 'error');
            return;
        }

        const btn = document.getElementById('schools-export-selected-btn');
        const originalText = btn ? btn.textContent : '';
        if (btn) { btn.disabled = true; btn.textContent = '⏳ جاري تجهيز ملف Excel...'; }

        try {
            await window.ensureExtraSchoolsLoaded();
            const allSchools = getAllSchools();
            const schoolByCode = new Map();
            const schoolByName = new Map();
            allSchools.forEach(s => {
                if (!s) return;
                if (s.code) schoolByCode.set(cleanSchoolCode(s.code), s);
                if (s.name) schoolByName.set(normArabic(s.name), s);
            });

            const snapshot = await fbDb.ref('students').once('value');
            const statsMap = new Map();

            snapshot.forEach(child => {
                const st = child.val();
                if (!st || typeof st !== 'object') return;
                const rawCode = cleanSchoolCode(st.school1Code || '');
                const rawName = cleanSchoolName(st.school1Name || '');
                if (!rawCode && !rawName) return;

                let matched = rawCode ? schoolByCode.get(rawCode) : null;
                if (!matched && rawName) matched = schoolByName.get(normArabic(rawName));

                const finalCode = matched ? cleanSchoolCode(matched.code) : rawCode;
                const finalName = matched ? cleanSchoolName(matched.name) : rawName;
                const finalList = matched ? matched.list : '';
                const key = finalCode || normArabic(finalName);

                if (!statsMap.has(key)) {
                    statsMap.set(key, {
                        code: finalCode || '-',
                        name: finalName || '-',
                        type: classifySchoolType(finalName, finalList),
                        count: 0
                    });
                }
                statsMap.get(key).count += 1;
            });

            const rows = Array.from(statsMap.values())
                .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'ar'));

            if (rows.length === 0) {
                showSchoolsAlert('⚠️ لا توجد مدارس مختارة كخيار أول في قاعدة البيانات حالياً.', 'warn');
                return;
            }

            const headers = ['ت', 'اسم المدرسة', 'كود المدرسة', 'نوع المدرسة', 'عدد الطلبة المطبقين'];
            const aoa = [headers];
            let totalStudents = 0;
            rows.forEach((r, idx) => {
                totalStudents += r.count;
                aoa.push([idx + 1, r.name, r.code, r.type, r.count]);
            });

            const ws = XLSX.utils.aoa_to_sheet(aoa);
            ws['!cols'] = [
                { wch: 6 },
                { wch: 36 },
                { wch: 14 },
                { wch: 16 },
                { wch: 20 }
            ];

            const wb = XLSX.utils.book_new();
            wb.Workbook = wb.Workbook || {};
            wb.Workbook.Views = [{ RTL: true }];
            XLSX.utils.book_append_sheet(wb, ws, 'المدارس المختارة');
            XLSX.writeFile(wb, 'المدارس_المختارة_خيار_اول.xlsx');

            showSchoolsAlert(`✅ تم تصدير <b>${rows.length}</b> مدرسة مختارة كخيار أول (بإجمالي <b>${totalStudents}</b> طالب مطبق) إلى ملف Excel بنجاح.`, 'success');
        } catch (err) {
            console.error('exportSelectedFirstChoiceSchoolsToExcel error:', err);
            showSchoolsAlert('❌ تعذر تصدير الملف: ' + escapeHtml(err && err.message ? err.message : err), 'error');
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = originalText; }
        }
    };

    function renderAllViews() {
        renderSchoolsList();
        renderSchoolRequestsSection();
        renderAllSchoolsSidebar();
    }

    window.filterSchoolsManagerList = function () {
        if (_activeView === 'requests') {
            renderSchoolRequestsSection();
        } else {
            renderSchoolsList();
        }
    };
    window.filterAllSchoolsSidebar = renderAllSchoolsSidebar;
    window._findExistingSchool = findExistingSchool;

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            initFirebaseSync();
            renderAllViews();
        });
    } else {
        initFirebaseSync();
        renderAllViews();
    }
})();

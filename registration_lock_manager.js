// =========================================================================
// التحكم بفتح وإيقاف استلام استمارات الطلبة من لوحة التحكم (عبر Firebase)
// يوقف استمارة الطالب فقط مع بقاء صفحة الإدارات وجميع الصفحات الأخرى مفعّلة
// =========================================================================
(function () {
    const FB_PATH = 'site_settings/student_registration';
    const LS_KEY = 'student_registration_setting';
    const DEFAULT_CLOSE_MSG = 'عذراً، تم إيقاف استلام استمارات الطلبة حالياً من قبل الإدارة. تبقى صفحة إدارات المدارس وبقية الصفحات مفعّلة.';

    let _state = {
        closed: false,
        message: DEFAULT_CLOSE_MSG,
        updatedAt: ''
    };
    let _loadedFromFirebase = false;
    let _loadPromise = null;

    function getFirebaseDb() {
        if (typeof db !== 'undefined' && db && typeof db.ref === 'function') return db;
        if (typeof firebase !== 'undefined' && firebase.database) return firebase.database();
        return null;
    }

    function escapeHtml(str) {
        return String(str || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function hydrateFromCache() {
        try {
            const cached = JSON.parse(localStorage.getItem(LS_KEY) || 'null');
            if (cached && typeof cached === 'object') {
                _state = {
                    closed: Boolean(cached.closed),
                    message: String(cached.message || DEFAULT_CLOSE_MSG).trim() || DEFAULT_CLOSE_MSG,
                    updatedAt: cached.updatedAt || ''
                };
            }
        } catch (_) {}
        window.STUDENT_REGISTRATION_CLOSED = _state.closed;
        window.STUDENT_REGISTRATION_CLOSE_MSG = _state.message;
    }

    function applyState(val) {
        if (val && typeof val === 'object') {
            _state = {
                closed: Boolean(val.closed),
                message: String(val.message || DEFAULT_CLOSE_MSG).trim() || DEFAULT_CLOSE_MSG,
                updatedAt: val.updatedAt || ''
            };
        } else {
            _state = { closed: false, message: DEFAULT_CLOSE_MSG, updatedAt: '' };
        }
        _loadedFromFirebase = true;
        window.STUDENT_REGISTRATION_CLOSED = _state.closed;
        window.STUDENT_REGISTRATION_CLOSE_MSG = _state.message;
        try {
            localStorage.setItem(LS_KEY, JSON.stringify(_state));
        } catch (_) {}

        updateAdminControlUI();
        updateStudentFormUI();
    }

    function updateAdminControlUI() {
        const badge = document.getElementById('reg-lock-status-badge');
        const toggleBtn = document.getElementById('reg-lock-toggle-btn');
        const msgInput = document.getElementById('reg-lock-message-input');

        if (badge) {
            if (_state.closed) {
                badge.textContent = '🔴 استلام استمارات الطلبة متوقف حالياً';
                badge.style.background = '#ffebee';
                badge.style.color = '#c62828';
                badge.style.borderColor = '#ef9a9a';
            } else {
                badge.textContent = '🟢 استلام استمارات الطلبة مفتوح حالياً';
                badge.style.background = '#e8f5e9';
                badge.style.color = '#1b5e20';
                badge.style.borderColor = '#a5d6a7';
            }
        }

        if (toggleBtn) {
            if (_state.closed) {
                toggleBtn.textContent = '🔓 إعادة فتح استلام استمارات الطلبة';
                toggleBtn.style.backgroundColor = '#1e7e34';
                toggleBtn.style.color = '#fff';
            } else {
                toggleBtn.textContent = '🔒 إيقاف استلام استمارات الطلبة';
                toggleBtn.style.backgroundColor = '#c62828';
                toggleBtn.style.color = '#fff';
            }
        }

        if (msgInput && document.activeElement !== msgInput) {
            msgInput.value = _state.message;
        }
    }

    function updateStudentFormUI() {
        const formSection = document.getElementById('student-form');
        if (!formSection) return;
        const card = formSection.querySelector('.card');
        if (!card) return;

        let banner = document.getElementById('student-registration-closed-banner');
        if (!banner) {
            banner = document.createElement('div');
            banner.id = 'student-registration-closed-banner';
            banner.style.cssText = 'display:none; background:#fff3e0; border:2px solid #e65100; border-radius:10px; padding:1.8rem 1.2rem; text-align:center; margin:0.5rem 0;';
            card.insertBefore(banner, card.firstChild);
        }

        const otherChildren = Array.from(card.children).filter(el => el !== banner);

        if (_state.closed) {
            banner.innerHTML = `
                <div style="font-size:2.4rem; margin-bottom:0.6rem;">🔒</div>
                <h2 style="color:#bf360c; margin:0 0 0.6rem 0; font-size:1.35rem;">استلام استمارات الطلبة متوقف حالياً</h2>
                <p style="color:#4e342e; font-size:1.02rem; line-height:1.7; max-width:650px; margin:0 auto;">${escapeHtml(_state.message)}</p>
            `;
            banner.style.display = 'block';
            otherChildren.forEach(el => {
                if (el.dataset.prevDisplay === undefined) {
                    el.dataset.prevDisplay = el.style.display || '';
                }
                el.style.display = 'none';
            });

            // إذا كان الطالب داخل خطوة اختيار المدارس أو المراجعة، أعده إلى صفحة رسالة الإغلاق
            const schoolSec = document.getElementById('school-selection');
            const reviewSec = document.getElementById('review-page');
            if ((schoolSec && schoolSec.classList.contains('active')) || (reviewSec && reviewSec.classList.contains('active'))) {
                if (typeof showPage === 'function') {
                    showPage('student-form');
                }
            }
        } else {
            banner.style.display = 'none';
            otherChildren.forEach(el => {
                if (el.dataset.prevDisplay !== undefined) {
                    el.style.display = el.dataset.prevDisplay;
                    delete el.dataset.prevDisplay;
                }
            });
        }
    }

    function showLockAlert(msg, isSuccess) {
        const el = document.getElementById('reg-lock-alert');
        if (!el) return;
        el.style.display = 'block';
        el.style.background = isSuccess ? '#e8f5e9' : '#ffebee';
        el.style.color = isSuccess ? '#1b5e20' : '#c62828';
        el.style.borderColor = isSuccess ? '#a5d6a7' : '#ffcdd2';
        el.textContent = msg;
    }

    window.ensureRegistrationSettingLoaded = async function () {
        if (_loadedFromFirebase) return _state;
        const fbDb = getFirebaseDb();
        if (!fbDb) return _state;
        if (!_loadPromise) {
            _loadPromise = fbDb.ref(FB_PATH).once('value')
                .then(snap => {
                    applyState(snap.val());
                    return _state;
                })
                .catch(err => {
                    console.warn('ensureRegistrationSettingLoaded warning:', err);
                    return _state;
                });
        }
        return _loadPromise;
    };

    window.isStudentRegistrationClosed = function () {
        return Boolean(_state.closed);
    };

    window.toggleStudentRegistrationLock = async function () {
        const fbDb = getFirebaseDb();
        if (!fbDb) {
            showLockAlert('تعذر الاتصال بقاعدة البيانات Firebase.', false);
            return;
        }
        const msgInput = document.getElementById('reg-lock-message-input');
        const customMsg = (msgInput && msgInput.value.trim()) ? msgInput.value.trim() : DEFAULT_CLOSE_MSG;
        const nextClosed = !_state.closed;

        const btn = document.getElementById('reg-lock-toggle-btn');
        if (btn) btn.disabled = true;
        try {
            await fbDb.ref(FB_PATH).set({
                closed: nextClosed,
                message: customMsg,
                updatedAt: new Date().toISOString()
            });
            showLockAlert(
                nextClosed
                    ? '✅ تم إيقاف استلام استمارات الطلبة فوراً. صفحة الإدارات وبقية الصفحات ما زالت مفعّلة.'
                    : '✅ تم إعادة فتح استلام استمارات الطلبة بنجاح.',
                true
            );
        } catch (err) {
            console.error('toggleStudentRegistrationLock error:', err);
            showLockAlert('❌ تعذر حفظ الإعداد في Firebase: ' + (err && err.message ? err.message : err), false);
        } finally {
            if (btn) btn.disabled = false;
        }
    };

    window.saveRegistrationCloseMessage = async function () {
        const fbDb = getFirebaseDb();
        if (!fbDb) {
            showLockAlert('تعذر الاتصال بقاعدة البيانات Firebase.', false);
            return;
        }
        const msgInput = document.getElementById('reg-lock-message-input');
        const customMsg = (msgInput && msgInput.value.trim()) ? msgInput.value.trim() : DEFAULT_CLOSE_MSG;
        try {
            await fbDb.ref(FB_PATH).set({
                closed: Boolean(_state.closed),
                message: customMsg,
                updatedAt: new Date().toISOString()
            });
            showLockAlert('✅ تم حفظ رسالة الإيقاف بنجاح.', true);
        } catch (err) {
            showLockAlert('❌ تعذر حفظ الرسالة: ' + (err && err.message ? err.message : err), false);
        }
    };

    // حماية دوال التقديم في صفحة الطالب حتى لو فُتحت الصفحة قبل الإيقاف
    function wrapStudentSubmissionFunctions() {
        if (typeof window.showPage === 'function' && !window.showPage._regLockWrapped) {
            const origShowPage = window.showPage;
            const wrappedShowPage = function (pageId) {
                if (_state.closed && (pageId === 'school-selection' || pageId === 'review-page')) {
                    updateStudentFormUI();
                    return origShowPage.call(this, 'student-form');
                }
                return origShowPage.apply(this, arguments);
            };
            wrappedShowPage._regLockWrapped = true;
            window.showPage = wrappedShowPage;
        }

        if (typeof window.saveStudentInfo === 'function' && !window.saveStudentInfo._regLockWrapped) {
            const origSave = window.saveStudentInfo;
            const wrappedSave = async function () {
                await window.ensureRegistrationSettingLoaded();
                if (_state.closed) {
                    updateStudentFormUI();
                    alert(_state.message);
                    return;
                }
                return origSave.apply(this, arguments);
            };
            wrappedSave._regLockWrapped = true;
            window.saveStudentInfo = wrappedSave;
        }

        if (typeof window.submitApplication === 'function' && !window.submitApplication._regLockWrapped) {
            const origSubmit = window.submitApplication;
            const wrappedSubmit = async function () {
                const fbDb = getFirebaseDb();
                if (fbDb) {
                    try {
                        const snap = await fbDb.ref(FB_PATH).once('value');
                        applyState(snap.val());
                    } catch (_) {}
                }
                if (_state.closed) {
                    updateStudentFormUI();
                    alert(_state.message);
                    if (typeof showPage === 'function') showPage('student-form');
                    return;
                }
                return origSubmit.apply(this, arguments);
            };
            wrappedSubmit._regLockWrapped = true;
            window.submitApplication = wrappedSubmit;
        }
    }

    function init() {
        hydrateFromCache();
        updateAdminControlUI();
        updateStudentFormUI();
        wrapStudentSubmissionFunctions();

        const fbDb = getFirebaseDb();
        if (fbDb) {
            try {
                fbDb.ref(FB_PATH).on('value', (snap) => {
                    applyState(snap.val());
                }, (err) => {
                    console.warn('student_registration listener warning:', err);
                });
            } catch (e) {
                console.warn('student_registration init warning:', e);
            }
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();

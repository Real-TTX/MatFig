/* Small helpers of the pages (no inline script: the CSP forbids it).
   - [data-print]        prints the page (the exposé)
   - [data-auto-submit]  a file input that sends its form as soon as a file is chosen (the upload of a sketch)
   - [data-web-share]    the share sheet of the device (shown only where the browser has one) */
(function () {
  'use strict';
  document.addEventListener('click', function (e) {
    var print = e.target.closest('[data-print]');
    if (print) { e.preventDefault(); window.print(); return; }
    var share = e.target.closest('[data-web-share]');
    if (share && navigator.share) {
      e.preventDefault();
      navigator.share({ title: share.getAttribute('data-share-title') || document.title, text: share.getAttribute('data-share-text') || '', url: share.getAttribute('data-share-url') || location.href }).catch(function () { /* cancelled */ });
    }
  });
  document.addEventListener('change', function (e) {
    var input = e.target.closest('[data-auto-submit]');
    if (input && input.files && input.files.length && input.form) { input.form.submit(); }
  });
  if (navigator.share) {
    document.querySelectorAll('[data-web-share]').forEach(function (b) { b.hidden = false; });
  }
})();

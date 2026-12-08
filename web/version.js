(function (root) {
  var v = '1.8.10';
  var code = 55;
  var repo = 'emrekus-png/farsca-turkce-sozluk';
  var apk = 'farsca-turkce-sozluk-apk';
  root.APP_VERSION = v;
  root.APP_VERSION_CODE = code;
  root.APP_REPO = repo;
  root.APP_APK_NAME = apk;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { APP_VERSION: v, APP_VERSION_CODE: code, APP_REPO: repo, APP_APK_NAME: apk };
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);

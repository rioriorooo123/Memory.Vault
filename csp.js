(function () {
  "use strict";
  var connect = "'none'";
  try {
    var raw = localStorage.getItem("memory-vault-sync-url");
    if (raw) {
      var url = new URL(raw);
      var local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
      if (url.protocol === "https:" || (url.protocol === "http:" && local)) connect = url.origin;
    }
  } catch (e) {}
  document.write(
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\'; style-src \'self\'; connect-src ' +
      connect +
      '; base-uri \'none\'; form-action \'none\'; object-src \'none\'">'
  );
})();

(function () {
  "use strict";
  var connect = "https: http://127.0.0.1:* http://localhost:*";
  document.write(
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'self\'; style-src \'self\'; img-src \'self\'; manifest-src \'self\'; worker-src \'self\'; connect-src ' +
      connect +
      '; base-uri \'none\'; form-action \'none\'; object-src \'none\'">'
  );
})();

/*
 * Premiere Bridge — shared ExtendScript core (loaded in Premiere Pro and After Effects).
 * ExtendScript is ES3: no let/const, arrow functions, JSON, Array#map/forEach/indexOf.
 */
// User scripts run here, in their own scope, so a script that declares `var ok` (or any other name)
// can't replace the bridge's own helpers.
function __claudeBridgeEval(__claudeSrc) { return eval(__claudeSrc); }

var __claudeBridge = (function () {
    var api = { version: "2.0.0", fns: {}, hostLoaded: false };

    var ESCAPES = { '"': '\\"', '\\': '\\\\', '\b': '\\b', '\f': '\\f', '\n': '\\n', '\r': '\\r', '\t': '\\t' };

    function quote(s) {
        return '"' + String(s).replace(/[\\"\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, function (c) {
            if (ESCAPES[c]) { return ESCAPES[c]; }
            var h = c.charCodeAt(0).toString(16);
            while (h.length < 4) { h = "0" + h; }
            return "\\u" + h;
        }) + '"';
    }

    function contains(arr, v) {
        for (var i = 0; i < arr.length; i++) { if (arr[i] === v) { return true; } }
        return false;
    }

    function isPlainObject(v) {
        try { return v.constructor === Object; } catch (e) { return false; }
    }

    function stringify(v, depth, seen) {
        depth = depth || 0;
        seen = seen || [];
        if (v === null || v === undefined) { return "null"; }
        var t = typeof v;
        if (t === "number") { return isFinite(v) ? String(v) : "null"; }
        if (t === "boolean") { return v ? "true" : "false"; }
        if (t === "string") { return quote(v); }
        if (t === "function") { return "null"; }
        if (depth > 12) { return quote("[max depth]"); }
        if (contains(seen, v)) { return quote("[circular]"); }
        try { if (typeof File !== "undefined" && (v instanceof File || v instanceof Folder)) { return quote(v.fsName); } } catch (e0) {}
        if (v instanceof Date) { return quote(v.toString()); }
        seen.push(v);
        var out;
        if (v instanceof Array) {
            var parts = [];
            for (var i = 0; i < v.length; i++) { parts.push(stringify(v[i], depth + 1, seen)); }
            out = "[" + parts.join(",") + "]";
        } else if (isPlainObject(v)) {
            var props = [];
            for (var k in v) {
                var val;
                try { val = v[k]; } catch (e1) { continue; }
                if (typeof val === "function" || val === undefined) { continue; }
                props.push(quote(k) + ":" + stringify(val, depth + 1, seen));
            }
            out = "{" + props.join(",") + "}";
        } else {
            // Host objects (Sequence, CompItem, ...) are not walked; return their type name.
            var s;
            try { s = String(v); } catch (e2) { s = "[host object]"; }
            out = quote(s);
        }
        seen.pop();
        return out;
    }

    function okJSON(result) { return stringify({ ok: true, result: result }); }

    function fail(e) { return stringify(failInfo(e)); }

    function failInfo(e) {
        var msg;
        try { msg = (e && e.message) ? e.message : String(e); } catch (x) { msg = "Unknown error"; }
        var info = { ok: false, error: msg };
        try { if (e && e.line) { info.line = e.line; } } catch (y) {}
        try {
            var f = e && e.fileName ? e.fileName : "";
            if (f && typeof f !== "string") { f = f.fsName || String(f); }
            if (f) { info.file = String(f); }
        } catch (z) {}
        return info;
    }

    api.stringify = stringify;
    api.execIsolated = true;

    // Premiere's ExtendScript has no JSON, and scripts use it anyway (53 failed scripts in past jobs): give them one.
    try {
        if (typeof JSON === "undefined") {
            $.global.JSON = {
                stringify: function (v) { return v === undefined ? undefined : stringify(v); },
                parse: function (s) { return eval("(" + String(s) + ")"); }
            };
        }
    } catch (e) {}

    // Run arbitrary ExtendScript source; the value of the last expression is returned.
    api.exec = function (src) {
        try {
            var r = __claudeBridgeEval(src);
            return okJSON(r);
        } catch (e) {
            var info = failInfo(e);
            // An error in the script itself: its line number is the script's, not this file's.
            try { if (e.source === src) { delete info.file; } } catch (x) {}
            return stringify(info);
        }
    };

    // Call a named helper registered by ppro.jsx / aeft.jsx.
    api.call = function (name, args) {
        try {
            if (!api.fns.hasOwnProperty(name)) { throw new Error("Unknown bridge function: " + name); }
            return okJSON(api.fns[name](args || {}));
        } catch (e) {
            return fail(e);
        }
    };

    // ---- small ES3 helpers shared by host files ----
    api.util = {
        contains: contains,
        has: function (o, k) { return o !== null && o !== undefined && o[k] !== undefined && o[k] !== null; },
        num: function (v, d) { return (typeof v === "number" && isFinite(v)) ? v : d; },
        round: function (v, places) { var m = Math.pow(10, places || 3); return Math.round(v * m) / m; },
        lower: function (s) { return String(s).toLowerCase(); },
        normPath: function (p) { return String(p || "").replace(/\\/g, "/").toLowerCase(); }
    };

    return api;
})();

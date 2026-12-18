/*
 * Copyright 2022 Ilker Temir <ilker@ilkertemir.com>
 * 
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

module.exports = function(app) {
  var plugin = {};

  plugin.id = "gusts";
  plugin.name = "Wind Gusts";
  plugin.description = "Calculates and publishes wind gust maxima over configurable windows";

  var unsubscribes = [];
  var gustSamples = [];
  var timer = null;
  var config = {};

  var MAX_RETENTION_MS = 24 * 60 * 60 * 1000;   // 24 h when 24 h output is enabled

  plugin.schema = {
    type: "object",
    properties: {
      inputPath: {
        type: "string",
        title: "Input wind speed path",
        default: "environment.wind.speedTrue"
      },
      enable1m: {
        type: "boolean",
        title: "Enable 1-minute gust",
        default: true
      },
      enable5m: {
        type: "boolean",
        title: "Enable 5-minute gust",
        default: true
      },
      enable1h: {
        type: "boolean",
        title: "Enable 1-hour gust",
        default: true
      },
      enable24h: {
        type: "boolean",
        title: "Enable 24-hour gust",
        default: false
      },
      output1mPath: {
        type: "string",
        title: "Output path - 1 minute gust",
        default: "environment.wind.oneMinute.gustTrue"
      },
      output5mPath: {
        type: "string",
        title: "Output path - 5 minute gust",
        default: "environment.wind.fiveMinutes.gustTrue"
      },
      output1hPath: {
        type: "string",
        title: "Output path - 1 hour gust",
        default: "environment.wind.oneHour.gustTrue"
      },
      output24hPath: {
        type: "string",
        title: "Output path - 24 hour gust",
        default: "environment.wind.twentyFourHours.gustTrue"
      }
    }
  };

  function addGust(ts, speed) {
    gustSamples.push({ date: new Date(ts), speed: speed });

    var now = Date.now();
    gustSamples = gustSamples.filter(function(item) {
      return (now - item.date.getTime()) <= MAX_RETENTION_MS;
    });

    app.debug("[gusts] Added gust " + speed.toFixed(2) + " m/s - buffer now has " + gustSamples.length + " samples");
    publishGusts();   // publish immediately on new data (first value appears right away)
  }

  function maxGustInWindow(windowMs) {
    var now = Date.now();
    var cutoff = now - windowMs;
    var max = -Infinity;
    var hasData = false;

    for (var i = gustSamples.length - 1; i >= 0; i--) {
      var item = gustSamples[i];
      if (item.date.getTime() < cutoff) break;
      if (item.speed > max) max = item.speed;
      hasData = true;
    }
    return hasData ? max : null;
  }

  function sendNullForDisabled() {
    var values = [];

    if (!config.enable1m && app.getSelfPath(config.output1mPath)) {
      values.push({ path: config.output1mPath, value: null });
      app.debug("[gusts] Clearing disabled path: " + config.output1mPath);
    }
    if (!config.enable5m && app.getSelfPath(config.output5mPath)) {
      values.push({ path: config.output5mPath, value: null });
      app.debug("[gusts] Clearing disabled path: " + config.output5mPath);
    }
    if (!config.enable1h && app.getSelfPath(config.output1hPath)) {
      values.push({ path: config.output1hPath, value: null });
      app.debug("[gusts] Clearing disabled path: " + config.output1hPath);
    }
    if (!config.enable24h && app.getSelfPath(config.output24hPath)) {
      values.push({ path: config.output24hPath, value: null });
      app.debug("[gusts] Clearing disabled path: " + config.output24hPath);
    }

    if (values.length > 0) {
      app.handleMessage(plugin.id, { updates: [{ values: values }] });
    }
  }

  function publishGusts() {
    var values = [];

    if (config.enable1m) {
      var max1m = maxGustInWindow(60 * 1000);
      if (max1m !== null) {
        values.push({ path: config.output1mPath, value: max1m });
      }
    }
    if (config.enable5m) {
      var max5m = maxGustInWindow(5 * 60 * 1000);
      if (max5m !== null) {
        values.push({ path: config.output5mPath, value: max5m });
      }
    }
    if (config.enable1h) {
      var max1h = maxGustInWindow(60 * 60 * 1000);
      if (max1h !== null) {
        values.push({ path: config.output1hPath, value: max1h });
      }
    }
    if (config.enable24h) {
      var max24h = maxGustInWindow(24 * 60 * 60 * 1000);
      if (max24h !== null) {
        values.push({ path: config.output24hPath, value: max24h });
      }
    }

    if (values.length === 0) return;

    app.debug("[gusts] Publishing gusts: " + JSON.stringify(values));
    app.handleMessage(plugin.id, {
      updates: [{
        values: values
      }]
    });
  }

  plugin.start = function(options) {
    config = {
      inputPath: options.inputPath || "environment.wind.speedTrue",
      enable1m: (options.enable1m !== undefined ? options.enable1m : true),
      enable5m: (options.enable5m !== undefined ? options.enable5m : true),
      enable1h: (options.enable1h !== undefined ? options.enable1h : true),
      enable24h: (options.enable24h !== undefined ? options.enable24h : false),
      output1mPath: options.output1mPath || "environment.wind.oneMinute.gustTrue",
      output5mPath: options.output5mPath || "environment.wind.fiveMinutes.gustTrue",
      output1hPath: options.output1hPath || "environment.wind.oneHour.gustTrue",
      output24hPath: options.output24hPath || "environment.wind.twentyFourHours.gustTrue"
    };

    gustSamples = [];
    sendNullForDisabled();               // remove stale values for any newly-disabled outputs

    function processDelta(data) {
      if (!data.updates || !data.updates[0] || !data.updates[0].values || !data.updates[0].values[0]) {
        return;
      }

      var dict = data.updates[0].values[0];
      var path = dict.path;
      var value = dict.value;

      if (path === config.inputPath) {
        var speed = null;
        if (typeof value === "number" && value >= 0) {
          speed = value;
        } else if (value && typeof value === "object" && typeof value.value === "number" && value.value >= 0) {
          speed = value.value;
        }

        if (speed !== null) {
          app.debug("[gusts] Received wind speed " + speed.toFixed(2) + " on " + path);
          addGust(Date.now(), speed);
        }
      }
    }

    app.setPluginStatus("Running - input: " + config.inputPath);

    var subscription = {
      context: "vessels.self",
      subscribe: [{
        path: config.inputPath,
        period: 100
      }]
    };

    app.subscriptionmanager.subscribe(
      subscription,
      unsubscribes,
      function(err) { app.error("[gusts] Subscription error: " + err); },
      processDelta
    );

    // keep the original 2-second publish cadence (also handles downward updates when old peaks expire)
    timer = setInterval(publishGusts, 2000);

    // warn if we never receive data
    setTimeout(function() {
      if (gustSamples.length === 0) {
        app.setPluginError("No wind data received on path \"" + config.inputPath + "\". Check debug log for \"Saw wind\" lines.");
      }
    }, 15000);
  };

  plugin.stop = function() {
    if (timer) clearInterval(timer);
    unsubscribes.forEach(function(unsub) {
      if (typeof unsub === "function") unsub();
    });
    unsubscribes = [];
    gustSamples = [];
  };

  return plugin;
};

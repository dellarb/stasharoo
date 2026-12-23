// Hourly housekeeping: recycle-bin retention, history pruning and stale S3 multipart cleanup in one job.
// Each step is a bounded, idempotent pass and failures are isolated so one step cannot skip the other.
cronAdd("stasharoo_housekeeping", "17 * * * *", () => {
  for (const [file, fn] of [
    ["/app_sr_admin.js", "cleanup"],
    ["/app_sr_s3.js", "cleanup"],
  ])
    try {
      require(__hooks + file)[fn]($app)
    } catch (e) {
      console.warn("Stasharoo housekeeping failed: " + file)
    }
})

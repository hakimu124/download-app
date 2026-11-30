package com.gitaru.app

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.IBinder
import android.os.StatFs
import android.provider.MediaStore
import androidx.core.app.NotificationCompat
import com.yausername.ffmpeg.FFmpeg
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.BufferedInputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap

class GitaruDownloadService : Service() {

    companion object {
        const val CHANNEL_ID = "gitaru_downloads"
        const val ACTION_START = "com.gitaru.app.action.START"
        const val ACTION_PAUSE = "com.gitaru.app.action.PAUSE"
        const val ACTION_CANCEL = "com.gitaru.app.action.CANCEL"

        const val EXTRA_ID = "id"
        const val EXTRA_URL = "url"
        const val EXTRA_TITLE = "title"
        const val EXTRA_EXT = "ext"
        const val EXTRA_FORMAT = "format"
        const val EXTRA_ENGINE = "engine"
        const val EXTRA_QUALITY = "quality"
        const val EXTRA_EXPECTED_SIZE = "expectedSize"
        const val EXTRA_NOTIFY = "notify"

        private const val NOTIF_BASE_ID = 4100

        data class ProgressEvent(
            val id: String,
            val received: Long,
            val total: Long,
            val percent: Int,
            val speed: Double,
            val remaining: Double?,
            val state: String,
            val canPause: Boolean = true,
            val partPath: String? = null
        )

        data class CompletionResult(
            val id: String,
            val path: String? = null,
            val size: Long = 0,
            val paused: Boolean = false,
            val received: Long = 0,
            val ext: String? = null,
            val mimeType: String? = null,
            val error: String? = null
        )

        var progressListener: ((ProgressEvent) -> Unit)? = null
        var completionListener: ((CompletionResult) -> Unit)? = null

        private val activeFlags = ConcurrentHashMap<String, ControlFlag>()
        private val activeDownloadKeys = ConcurrentHashMap.newKeySet<String>()

        class ControlFlag {
            @Volatile var paused = false
            @Volatile var cancelled = false
            @Volatile var connection: HttpURLConnection? = null
            @Volatile var job: Job? = null
            @Volatile var usesYtDlp = false
        }

        fun requestPause(id: String): Boolean {
            val flag = activeFlags[id] ?: return false
            if (flag.usesYtDlp) return false
            flag.paused = true
            flag.connection?.disconnect()
            return true
        }

        fun requestCancel(id: String): Boolean {
            val flag = activeFlags[id] ?: return false
            flag.cancelled = true
            if (flag.usesYtDlp) {
                YoutubeDL.destroyProcessById(id)
            } else {
                flag.connection?.disconnect()
            }
            return true
        }
    }

    private val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                val id = intent.getStringExtra(EXTRA_ID) ?: return START_NOT_STICKY
                val url = intent.getStringExtra(EXTRA_URL) ?: return START_NOT_STICKY
                val title = intent.getStringExtra(EXTRA_TITLE) ?: "Gitaru download"
                val ext = intent.getStringExtra(EXTRA_EXT) ?: "mp4"
                val format = intent.getStringExtra(EXTRA_FORMAT) ?: "video"
                val engine = intent.getStringExtra(EXTRA_ENGINE) ?: "direct"
                val quality = intent.getStringExtra(EXTRA_QUALITY) ?: "best"
                val expectedSize = intent.getLongExtra(EXTRA_EXPECTED_SIZE, 0L)
                val notify = intent.getBooleanExtra(EXTRA_NOTIFY, true)

                startForeground(
                    NOTIF_BASE_ID,
                    buildProgressNotification(id, title, 0, true).build()
                )
                launchDownload(id, url, title, ext, format, engine, quality, expectedSize, notify)
            }
            ACTION_PAUSE -> {
                val id = intent.getStringExtra(EXTRA_ID)
                if (id != null) requestPause(id)
            }
            ACTION_CANCEL -> {
                val id = intent.getStringExtra(EXTRA_ID)
                if (id != null) requestCancel(id)
            }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    private fun launchDownload(
        id: String,
        rawUrl: String,
        title: String,
        ext: String,
        format: String,
        engine: String,
        quality: String,
        expectedSize: Long,
        notifyOnComplete: Boolean,
        directRetryCount: Int = 0,
        retryOwnsKey: Boolean = false
    ) {
        val downloadKey = "$rawUrl::$format::$quality"
        if (activeFlags.containsKey(id)) {
            completionListener?.invoke(
                CompletionResult(id, error = "A download with this identifier is already in progress.")
            )
            return
        }
        val keyAvailable = retryOwnsKey || activeDownloadKeys.add(downloadKey)
        if (!keyAvailable) {
            completionListener?.invoke(
                CompletionResult(id, error = "This exact media download is already in progress.")
            )
            return
        }
        val control = ControlFlag().apply { usesYtDlp = engine == "ytdlp" }
        if (activeFlags.putIfAbsent(id, control) != null) {
            activeDownloadKeys.remove(downloadKey)
            completionListener?.invoke(
                CompletionResult(id, error = "A download with this identifier is already in progress.")
            )
            return
        }

        control.job = scope.launch {
            val safeName = sanitizeName(title)
            var safeExt = ext.replace(Regex("[^a-zA-Z0-9]"), "").lowercase().ifEmpty { "mp4" }
            val workDir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: filesDir
            if (!workDir.exists()) workDir.mkdirs()

            val partFile = File(workDir, "$safeName-$id.$safeExt.part")
            var existingBytes = if (partFile.exists()) partFile.length() else 0L
            var retryHandedOff = false

            try {
                // Check available storage
                val stat = StatFs(workDir.absolutePath)
                val availBytes = stat.availableBytes
                if (expectedSize > 0 && availBytes < expectedSize + 5L * 1024L * 1024L) {
                    throw IllegalStateException("Insufficient storage space on device.")
                }

                if (engine == "ytdlp") {
                    val result = downloadWithYtDlp(
                        id,
                        rawUrl,
                        safeName,
                        format,
                        quality,
                        workDir,
                        control
                    )
                    if (notifyOnComplete) showFinishedNotification(title, true, null)
                    completionListener?.invoke(result)
                    return@launch
                }

                var currentUrl = rawUrl
                var conn: HttpURLConnection? = null
                var redirects = 0
                while (redirects <= 6) {
                    val urlObj = URL(currentUrl)
                    val c = (urlObj.openConnection() as HttpURLConnection).apply {
                        connectTimeout = 15000
                        readTimeout = 25000
                        instanceFollowRedirects = false
                        setRequestProperty("User-Agent", "Gitaru/1.0 (Android)")
                        if (existingBytes > 0) {
                            setRequestProperty("Range", "bytes=$existingBytes-")
                        }
                    }
                    control.connection = c
                    c.connect()
                    val code = c.responseCode
                    if (code in listOf(301, 302, 303, 307, 308)) {
                        val location = c.getHeaderField("Location")
                        c.disconnect()
                        if (location.isNullOrBlank()) throw IllegalStateException("Redirect missing target URL.")
                        currentUrl = URL(urlObj, location).toString()
                        redirects++
                        continue
                    }
                    conn = c
                    break
                }

                val activeConn = conn ?: throw IllegalStateException("Too many redirects.")
                val statusCode = activeConn.responseCode
                if (statusCode == 416 && existingBytes > 0) {
                    activeConn.disconnect()
                    partFile.delete()
                    existingBytes = 0
                    throw IllegalStateException("Partial file expired. Please retry.")
                }
                if (statusCode == 401 || statusCode == 403) {
                    throw IllegalStateException("Access denied (HTTP $statusCode). Source requires authorization or link expired.")
                }
                if (statusCode == 404 || statusCode == 410) {
                    throw IllegalStateException("Media unavailable or link has expired (HTTP $statusCode).")
                }
                if (statusCode == 429) {
                    throw IllegalStateException("Server rate-limited this request. Wait and retry.")
                }
                if (statusCode < 200 || statusCode >= 300) {
                    throw IllegalStateException("Server returned HTTP $statusCode.")
                }
                val contentType = (activeConn.contentType ?: "").lowercase().substringBefore(";").trim()
                if (contentType.startsWith("text/") ||
                    contentType in setOf("application/json", "application/xml", "application/xhtml+xml")) {
                    throw IllegalStateException("The source returned a webpage or metadata response, not a media file.")
                }

                val isPartial = statusCode == 206
                if (!isPartial && existingBytes > 0) {
                    existingBytes = 0
                }
                val contentLength = activeConn.contentLengthLong
                val totalBytes = if (contentLength > 0) existingBytes + contentLength else expectedSize
                var received = existingBytes
                val startedAt = System.currentTimeMillis()
                var lastUiEmit = 0L

                val input = BufferedInputStream(activeConn.inputStream)
                if (existingBytes == 0L) {
                    input.mark(64)
                    val prefix = ByteArray(64)
                    val prefixLength = input.read(prefix)
                    input.reset()
                    val detected = detectMediaType(prefix.copyOf(prefixLength.coerceAtLeast(0)), contentType, safeExt)
                    if (format == "audio" && detected.first != "audio") {
                        throw IllegalStateException("The source returned video content while an audio file was selected.")
                    }
                    if (format == "video" && detected.first != "video") {
                        throw IllegalStateException("The source returned audio content while a video file was selected.")
                    }
                    if ((contentType.startsWith("audio/") && detected.first != "audio") ||
                        (contentType.startsWith("video/") && detected.first != "video")) {
                        throw IllegalStateException("The response content type does not match the detected media file.")
                    }
                    safeExt = detected.second
                } else {
                    FileInputStream(partFile).use { partial ->
                        val prefix = ByteArray(64)
                        val prefixLength = partial.read(prefix)
                        val detected = detectMediaType(prefix.copyOf(prefixLength.coerceAtLeast(0)), "", safeExt)
                        if ((format == "audio" && detected.first != "audio") ||
                            (format == "video" && detected.first != "video")) {
                            throw IllegalStateException("The partial file is not the selected media type.")
                        }
                        safeExt = detected.second
                    }
                }

                FileOutputStream(partFile, isPartial).use { out ->
                    input.use { stream ->
                        val buffer = ByteArray(32 * 1024)
                        while (true) {
                            if (control.cancelled || control.paused) break
                            val read = stream.read(buffer)
                            if (read == -1) break
                            out.write(buffer, 0, read)
                            received += read

                            val now = System.currentTimeMillis()
                            if (now - lastUiEmit >= 200) {
                                lastUiEmit = now
                                val elapsedSec = ((now - startedAt).coerceAtLeast(50)) / 1000.0
                                val speed = (received - existingBytes) / elapsedSec
                                val pct = if (totalBytes > 0) ((received * 100) / totalBytes).toInt().coerceIn(0, 99) else 0
                                val rem = if (totalBytes > 0 && speed > 0) (totalBytes - received) / speed else null
                                progressListener?.invoke(
                                    ProgressEvent(id, received, totalBytes, pct, speed, rem, "downloading", true, partFile.absolutePath)
                                )
                                updateNotification(NOTIF_BASE_ID, buildProgressNotification(id, title, pct, false).build())
                            }
                        }
                    }
                }
                activeConn.disconnect()

                if (control.cancelled) {
                    partFile.delete()
                    completionListener?.invoke(CompletionResult(id, error = "Download cancelled."))
                    return@launch
                }
                if (control.paused) {
                    val pct = if (totalBytes > 0) ((received * 100) / totalBytes).toInt().coerceIn(0, 99) else 0
                    progressListener?.invoke(ProgressEvent(id, received, totalBytes, pct, 0.0, null, "paused", true, partFile.absolutePath))
                    completionListener?.invoke(CompletionResult(id, paused = true, received = received, path = partFile.absolutePath))
                    return@launch
                }
                if (totalBytes > 0 && received != totalBytes) {
                    throw IllegalStateException("The media transfer ended early; the incomplete file was discarded.")
                }

                val savedUri = saveToPublicDownloads(partFile, "$safeName.$safeExt", guessMime(safeExt, format))
                val finalSize = partFile.length()
                partFile.delete()

                progressListener?.invoke(ProgressEvent(id, finalSize, finalSize, 100, 0.0, 0.0, "completed", false))
                if (notifyOnComplete) {
                    showFinishedNotification(title, true, null)
                }
                completionListener?.invoke(
                    CompletionResult(
                        id,
                        path = savedUri,
                        size = finalSize,
                        ext = safeExt,
                        mimeType = guessMime(safeExt, format)
                    )
                )
            } catch (e: Exception) {
                if (control.cancelled) {
                    partFile.delete()
                    completionListener?.invoke(CompletionResult(id, error = "Download cancelled."))
                } else if (control.paused) {
                    completionListener?.invoke(CompletionResult(id, paused = true, received = partFile.length(), path = partFile.absolutePath))
                } else if (
                    engine != "ytdlp" &&
                    directRetryCount < 2 &&
                    isRetryableYtDlpError(e.message)
                ) {
                    control.connection?.disconnect()
                    activeFlags.remove(id, control)
                    delay(500L * (directRetryCount + 1))
                    retryHandedOff = true
                    launchDownload(
                        id,
                        rawUrl,
                        title,
                        ext,
                        format,
                        engine,
                        quality,
                        expectedSize,
                        notifyOnComplete,
                        directRetryCount + 1,
                        true
                    )
                } else {
                    partFile.delete()
                    val msg = if (engine == "ytdlp") {
                        friendlyYtDlpError(e.message)
                    } else {
                        e.message ?: "Download failed."
                    }
                    if (notifyOnComplete) showFinishedNotification(title, false, msg)
                    completionListener?.invoke(CompletionResult(id, error = msg))
                }
            } finally {
                if (!retryHandedOff) {
                    if (engine == "ytdlp") deleteYtDlpFiles(workDir, id)
                    activeFlags.remove(id, control)
                    activeDownloadKeys.remove(downloadKey)
                    if (activeFlags.isEmpty()) {
                        stopForeground(STOP_FOREGROUND_REMOVE)
                        stopSelf()
                    }
                }
            }
        }
    }

    private fun downloadWithYtDlp(
        id: String,
        sourceUrl: String,
        title: String,
        format: String,
        quality: String,
        workDir: File,
        control: ControlFlag
    ): CompletionResult {
        YoutubeDL.init(applicationContext)
        FFmpeg.init(applicationContext)
        if (control.cancelled) throw IllegalStateException("Download cancelled.")

        val outputDir = File(workDir, "gitaru-ytdlp").apply {
            if (!exists() && !mkdirs()) throw IllegalStateException("Could not create temporary download folder.")
        }
        val request = YoutubeDLRequest(sourceUrl)
            .addOption("--no-playlist")
            .addOption("--no-warnings")
            .addOption("--no-mtime")
            .addOption("--newline")
            .addOption("--socket-timeout", "20")
            .addOption("--retries", "2")
            .addOption("--fragment-retries", "2")
            .addOption("--extractor-retries", "1")
            .addOption("--file-access-retries", "1")
            .addOption("-o", File(outputDir, "$id.%(ext)s").absolutePath)

        if (format == "audio") {
            request.addOption("-f", "bestaudio/best")
            if (quality == "mp3" || quality == "m4a") {
                request.addOption("-x")
                request.addOption("--audio-format", quality)
            }
        } else {
            request.addOption("-f", buildYtDlpFormatSelector(format, quality))
        }

        var currentTotal = 0L
        var currentReceived = 0L
        var currentSpeed = 0.0
        YoutubeDL.execute(request, id, true) { progress, eta, line ->
            val parsedPercent = progress.toInt()
            if (parsedPercent >= 0) {
                val currentPercent = parsedPercent.coerceIn(0, 99)
                parseHumanSize(line, "of")?.let { currentTotal = it }
                parseHumanSize(line, "at")?.let { currentSpeed = it.toDouble() }
                if (currentTotal > 0) {
                    currentReceived = (currentTotal * currentPercent) / 100L
                }
                val remaining = eta.takeIf { it >= 0 }?.toDouble()
                progressListener?.invoke(
                    ProgressEvent(
                        id,
                        currentReceived,
                        currentTotal,
                        currentPercent,
                        currentSpeed,
                        remaining,
                        "downloading",
                        canPause = false
                    )
                )
                updateNotification(
                    NOTIF_BASE_ID,
                    buildProgressNotification(id, title, currentPercent, false).build()
                )
            }
        }
        if (control.cancelled) throw IllegalStateException("Download cancelled.")

        val output = outputDir.listFiles()
            ?.filter { it.isFile && it.name.startsWith("$id.") && !it.name.contains(".part") }
            ?.maxByOrNull { it.lastModified() }
            ?: throw IllegalStateException("The extractor completed without producing a media file.")
        if (output.length() <= 0L) {
            throw IllegalStateException("The extractor produced an empty media file.")
        }

        val outputExt = output.extension.lowercase()
        val prefix = FileInputStream(output).use { input ->
            val bytes = ByteArray(64)
            val count = input.read(bytes)
            if (count > 0) bytes.copyOf(count) else ByteArray(0)
        }
        val detected = detectMediaType(prefix, guessMime(outputExt, format), outputExt)
        if (format == "video" && detected.first != "video") {
            throw IllegalStateException("The extractor returned audio content for a video download.")
        }
        if (format == "audio" && detected.first != "audio" && outputExt !in setOf("webm", "mkv")) {
            throw IllegalStateException("The extractor returned video content for an audio download.")
        }

        val actualExt = detected.second
        val mimeType = guessMime(actualExt, format)
        val savedUri = saveToPublicDownloads(output, "$title.$actualExt", mimeType)
        val finalSize = output.length()
        progressListener?.invoke(
            ProgressEvent(id, finalSize, finalSize, 100, 0.0, 0.0, "completed", false)
        )
        return CompletionResult(id, path = savedUri, size = finalSize, ext = actualExt, mimeType = mimeType)
    }

    private fun parseHumanSize(line: String, marker: String): Long? {
        val markerIndex = line.indexOf(marker, ignoreCase = true)
        if (markerIndex < 0) return null
        val value = Regex("""([0-9]+(?:\.[0-9]+)?)\s*([KMGT]?i?B|B)""", RegexOption.IGNORE_CASE)
            .find(line.substring(markerIndex + marker.length))
            ?: return null
        val number = value.groupValues[1].toDoubleOrNull() ?: return null
        val unit = value.groupValues[2].uppercase()
        val multiplier = when {
            unit.startsWith("K") -> 1024.0
            unit.startsWith("M") -> 1024.0 * 1024
            unit.startsWith("G") -> 1024.0 * 1024 * 1024
            unit.startsWith("T") -> 1024.0 * 1024 * 1024 * 1024
            else -> 1.0
        }
        return (number * multiplier).toLong().takeIf { it > 0 }
    }

    private fun deleteYtDlpFiles(workDir: File, id: String) {
        File(workDir, "gitaru-ytdlp").listFiles()
            ?.filter { it.isFile && it.name.startsWith("$id.") }
            ?.forEach { it.delete() }
    }

    private fun saveToPublicDownloads(sourceFile: File, displayName: String, mimeType: String): String {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val uniqueName = uniqueDownloadName(displayName)
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, uniqueName)
                put(MediaStore.Downloads.MIME_TYPE, mimeType)
                put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/Gitaru")
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val resolver = contentResolver
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: throw IllegalStateException("Could not create destination entry in Downloads.")
            try {
                resolver.openOutputStream(uri)?.use { out ->
                    FileInputStream(sourceFile).use { input -> input.copyTo(out) }
                } ?: throw IllegalStateException("Could not write to Downloads folder.")

                val savedSize = resolver.openFileDescriptor(uri, "r")?.use { it.statSize }
                    ?: throw IllegalStateException("Could not verify the saved media file.")
                if (savedSize != sourceFile.length()) {
                    throw IllegalStateException("The saved media file is incomplete and was discarded.")
                }

                values.clear()
                values.put(MediaStore.Downloads.IS_PENDING, 0)
                if (resolver.update(uri, values, null, null) <= 0) {
                    throw IllegalStateException("Could not finish saving the media file.")
                }
                return uri.toString()
            } catch (e: Exception) {
                resolver.delete(uri, null, null)
                throw e
            }
        } else {
            @Suppress("DEPRECATION")
            val downloadsDir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "Gitaru")
            if (!downloadsDir.exists()) downloadsDir.mkdirs()
            var target = File(downloadsDir, displayName)
            var idx = 1
            val dot = displayName.lastIndexOf('.')
            val base = if (dot > 0) displayName.substring(0, dot) else displayName
            val ext = if (dot > 0) displayName.substring(dot) else ""
            while (target.exists()) {
                target = File(downloadsDir, "$base ($idx)$ext")
                idx++
            }
            sourceFile.copyTo(target, overwrite = false)
            if (target.length() != sourceFile.length()) {
                target.delete()
                throw IllegalStateException("The saved media file is incomplete and was discarded.")
            }
            return Uri.fromFile(target).toString()
        }
    }

    private fun uniqueDownloadName(displayName: String): String {
        val dot = displayName.lastIndexOf('.')
        val base = if (dot > 0) displayName.substring(0, dot) else displayName
        val ext = if (dot > 0) displayName.substring(dot) else ""
        var candidate = displayName
        var index = 1
        while (true) {
            val cursor = contentResolver.query(
                MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                arrayOf(MediaStore.Downloads._ID),
                "${MediaStore.Downloads.DISPLAY_NAME} = ?",
                arrayOf(candidate),
                null
            ) ?: throw IllegalStateException("Could not check the Downloads folder for duplicate names.")
            val exists = cursor.use { it.moveToFirst() }
            if (!exists) return candidate
            candidate = "$base ($index)$ext"
            index++
        }
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Gitaru Downloads",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Shows progress for active and completed downloads"
            }
            manager.createNotificationChannel(channel)
        }
    }

    private fun buildProgressNotification(
        id: String,
        title: String,
        percent: Int,
        indeterminate: Boolean
    ): NotificationCompat.Builder {
        val cancelIntent = PendingIntent.getService(
            this,
            id.hashCode(),
            Intent(this, GitaruDownloadService::class.java).apply {
                action = ACTION_CANCEL
                putExtra(EXTRA_ID, id)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val openAppIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(if (indeterminate) "Starting download..." else "Downloading: $percent%")
            .setSmallIcon(android.R.drawable.stat_sys_download)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setProgress(100, percent, indeterminate)
            .setContentIntent(openAppIntent)
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Cancel", cancelIntent)
    }

    private fun updateNotification(notifId: Int, notification: android.app.Notification) {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        manager.notify(notifId, notification)
    }

    private fun showFinishedNotification(title: String, success: Boolean, error: String?) {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(if (success) "Download complete" else "Download failed")
            .setContentText(if (success) title else (error ?: title))
            .setSmallIcon(if (success) android.R.drawable.stat_sys_download_done else android.R.drawable.stat_notify_error)
            .setAutoCancel(true)
        manager.notify(NOTIF_BASE_ID + 1, builder.build())
    }

    private fun sanitizeName(raw: String): String {
        return raw.replace(Regex("""[<>:"/\\|?*\u0000-\u001F]"""), "_")
            .replace(Regex("""\s+"""), " ")
            .trim()
            .take(120)
            .ifEmpty { "gitaru-download" }
    }

    private fun guessMime(ext: String, format: String = "video"): String = when (ext.lowercase()) {
        "mp4", "m4v" -> "video/mp4"
        "webm" -> if (format == "audio") "audio/webm" else "video/webm"
        "mkv" -> if (format == "audio") "audio/x-matroska" else "video/x-matroska"
        "mov" -> "video/quicktime"
        "avi" -> "video/x-msvideo"
        "flv" -> "video/x-flv"
        "ts" -> "video/mp2t"
        "mp3" -> "audio/mpeg"
        "m4a" -> "audio/mp4"
        "aac" -> "audio/aac"
        "ogg", "opus" -> "audio/ogg"
        "wav" -> "audio/wav"
        "flac" -> "audio/flac"
        else -> "application/octet-stream"
    }

    private fun detectMediaType(prefix: ByteArray, contentType: String, preferredExt: String): Pair<String, String> {
        if (prefix.size < 12) {
            throw IllegalStateException("The source ended before a complete media header was received.")
        }
        val text = String(prefix, 0, minOf(prefix.size, 16), Charsets.US_ASCII)
        return when {
            text.startsWith("ID3") -> "audio" to "mp3"
            text.startsWith("fLaC") -> "audio" to "flac"
            text.startsWith("OggS") -> "audio" to if (preferredExt == "opus") "opus" else "ogg"
            text.startsWith("RIFF") && text.substring(8, 12) == "WAVE" -> "audio" to "wav"
            text.startsWith("RIFF") && text.substring(8, 12) == "AVI " -> "video" to "avi"
            text.startsWith("FLV") -> "video" to "flv"
            prefix[0] == 0x1a.toByte() && prefix[1] == 0x45.toByte() &&
                prefix[2] == 0xdf.toByte() && prefix[3] == 0xa3.toByte() ->
                "video" to if (contentType.contains("matroska") || preferredExt == "mkv") "mkv" else "webm"
            text.substring(4, 8) in setOf("ftyp", "styp") ->
                (if (contentType.startsWith("audio/") || preferredExt == "m4a") "audio" else "video") to
                    when {
                        contentType.startsWith("audio/") || preferredExt == "m4a" -> "m4a"
                        preferredExt in setOf("m4v", "mov", "3gp") -> preferredExt
                        else -> "mp4"
                    }
            prefix[0] == 0xff.toByte() && (prefix[1].toInt() and 0xf6) == 0xf0 -> "audio" to "aac"
            prefix[0] == 0xff.toByte() && (prefix[1].toInt() and 0xe0) == 0xe0 -> "audio" to "mp3"
            prefix[0] == 0x47.toByte() && (prefix.size < 189 || prefix[188] == 0x47.toByte()) -> "video" to "ts"
            else -> throw IllegalStateException("The response is not a recognized audio or video file; it was not saved.")
        }
    }
}

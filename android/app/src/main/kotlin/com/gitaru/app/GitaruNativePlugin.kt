package com.gitaru.app

import android.app.DownloadManager
import android.content.ClipData
import android.content.ContentUris
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.yausername.ffmpeg.FFmpeg
import com.yausername.youtubedl_android.YoutubeDL
import com.yausername.youtubedl_android.YoutubeDLRequest
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.URL
import java.util.concurrent.ConcurrentHashMap

@CapacitorPlugin(name = "GitaruNative")
class GitaruNativePlugin : Plugin() {

    companion object {
        @Volatile
        private var instance: GitaruNativePlugin? = null
        @Volatile
        private var pendingSharedUrl: String? = null

        fun deliverSharedUrl(url: String) {
            val active = instance
            if (active != null) {
                val payload = JSObject().put("url", url)
                active.notifyListeners("sharedUrlReceived", payload)
            } else {
                pendingSharedUrl = url
            }
        }
    }

    private val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())
    private val pendingDownloadCalls = ConcurrentHashMap<String, PluginCall>()

    override fun load() {
        instance = this
        GitaruDownloadService.progressListener = { ev ->
            val data = JSObject()
                .put("id", ev.id)
                .put("received", ev.received)
                .put("total", ev.total)
                .put("percent", ev.percent)
                .put("speed", ev.speed)
                .put("state", ev.state)
                .put("canPause", ev.canPause)
                .put("partPath", ev.partPath)
            if (ev.remaining != null) data.put("remaining", ev.remaining)
            notifyListeners("downloadProgress", data)
        }

        GitaruDownloadService.completionListener = { res ->
            val call = pendingDownloadCalls.remove(res.id)
            if (call != null) {
                if (res.error != null) {
                    call.reject(res.error)
                } else {
                    val obj = JSObject()
                        .put("id", res.id)
                        .put("path", res.path)
                        .put("size", res.size)
                        .put("ext", res.ext)
                        .put("mimeType", res.mimeType)
                        .put("paused", res.paused)
                        .put("received", res.received)
                    call.resolve(obj)
                }
            }
        }
    }

    @PluginMethod
    fun getCapabilities(call: PluginCall) {
        val pkgInfo = context.packageManager.getPackageInfo(context.packageName, 0)
        val obj = JSObject()
            .put("version", pkgInfo.versionName ?: "1.0.0")
            .put("defaultFolder", "Downloads/Gitaru")
            .put("ytdlp", true)
            .put("ffmpeg", true)
        call.resolve(obj)
    }

    @PluginMethod
    fun getPendingSharedUrl(call: PluginCall) {
        val url = pendingSharedUrl
        pendingSharedUrl = null
        call.resolve(JSObject().put("url", url))
    }

    @PluginMethod
    fun inspectMedia(call: PluginCall) {
        val rawUrl = call.getString("url")?.trim() ?: ""
        if (rawUrl.isEmpty()) {
            call.reject("Paste a media link first.")
            return
        }
        scope.launch {
            try {
                val parsed = validateSafeUrl(rawUrl)
                val info = probeMediaSource(parsed.toString())
                call.resolve(info)
            } catch (e: Exception) {
                call.reject(e.message ?: "Could not inspect this media source.")
            }
        }
    }

    @PluginMethod
    fun startDownload(call: PluginCall) {
        val id = call.getString("id") ?: java.util.UUID.randomUUID().toString()
        val engine = call.getString("engine") ?: "direct"
        val rawUrl = if (engine == "ytdlp") {
            call.getString("sourceUrl") ?: call.getString("url") ?: ""
        } else {
            call.getString("url") ?: call.getString("sourceUrl") ?: ""
        }
        val title = call.getString("title") ?: "Gitaru download"
        val ext = call.getString("ext") ?: "mp4"
        val expectedSize = call.getLong("expectedSize") ?: 0L
        val notify = call.getBoolean("notify") ?: true

        if (rawUrl.isBlank()) {
            call.reject("Missing download URL.")
            return
        }

        if (pendingDownloadCalls.putIfAbsent(id, call) != null) {
            call.reject("A download with this identifier is already in progress.")
            return
        }
        val intent = Intent(context, GitaruDownloadService::class.java).apply {
            action = GitaruDownloadService.ACTION_START
            putExtra(GitaruDownloadService.EXTRA_ID, id)
            putExtra(GitaruDownloadService.EXTRA_URL, rawUrl)
            putExtra(GitaruDownloadService.EXTRA_TITLE, title)
            putExtra(GitaruDownloadService.EXTRA_EXT, ext)
            putExtra(GitaruDownloadService.EXTRA_FORMAT, call.getString("format") ?: "video")
            putExtra(GitaruDownloadService.EXTRA_ENGINE, engine)
            putExtra(GitaruDownloadService.EXTRA_QUALITY, call.getString("quality") ?: "best")
            putExtra(GitaruDownloadService.EXTRA_EXPECTED_SIZE, expectedSize)
            putExtra(GitaruDownloadService.EXTRA_NOTIFY, notify)
        }
        try {
            ContextCompat.startForegroundService(context, intent)
        } catch (e: Exception) {
            pendingDownloadCalls.remove(id, call)
            call.reject(e.message ?: "Could not start the Android download service.")
        }
    }

    @PluginMethod
    fun pauseDownload(call: PluginCall) {
        val id = call.getString("id") ?: ""
        call.resolve(JSObject().put("paused", GitaruDownloadService.requestPause(id)))
    }

    @PluginMethod
    fun cancelDownload(call: PluginCall) {
        val id = call.getString("id") ?: ""
        call.resolve(JSObject().put("cancelled", GitaruDownloadService.requestCancel(id)))
    }

    @PluginMethod
    fun openFile(call: PluginCall) {
        val uriStr = call.getString("uri")
        if (uriStr.isNullOrBlank()) {
            call.reject("File location not found.")
            return
        }
        try {
            val uri = uriForExternalAccess(Uri.parse(uriStr))
            val mime = call.getString("mimeType")?.takeIf { it.isNotBlank() } ?: "*/*"
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, mime)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            call.resolve()
        } catch (e: Exception) {
            call.reject("No installed app can open this media file.")
        }
    }

    @PluginMethod
    fun openDownloadsFolder(call: PluginCall) {
        try {
            val intent = Intent(DownloadManager.ACTION_VIEW_DOWNLOADS).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(intent)
            call.resolve()
        } catch (e: Exception) {
            call.reject("Could not open Downloads folder.")
        }
    }

    @PluginMethod
    fun shareFile(call: PluginCall) {
        val uri = call.getString("uri")?.let { Uri.parse(it) }
        if (uri == null) {
            call.reject("File location not found.")
            return
        }
        try {
            val title = call.getString("title") ?: "Gitaru media"
            val mimeType = call.getString("mimeType")?.takeIf { it.isNotBlank() } ?: "*/*"
            val shareUri = uriForExternalAccess(uri)
            val sendIntent = Intent(Intent.ACTION_SEND).apply {
                type = mimeType
                putExtra(Intent.EXTRA_STREAM, shareUri)
                clipData = ClipData.newUri(context.contentResolver, title, shareUri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val chooser = Intent.createChooser(sendIntent, "Share media").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(chooser)
            call.resolve()
        } catch (e: Exception) {
            call.reject(e.message ?: "Could not share this media file.")
        }
    }

    @PluginMethod
    fun listDownloads(call: PluginCall) {
        scope.launch {
            try {
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
                    call.resolve(JSObject().put("supported", false).put("files", JSArray()))
                    return@launch
                }

                val files = JSArray()
                val projection = arrayOf(
                    MediaStore.Downloads._ID,
                    MediaStore.Downloads.DISPLAY_NAME,
                    MediaStore.Downloads.MIME_TYPE,
                    MediaStore.Downloads.SIZE,
                    MediaStore.Downloads.DATE_ADDED,
                    MediaStore.Downloads.RELATIVE_PATH
                )
                val cursor = context.contentResolver.query(
                    MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                    projection,
                    "${MediaStore.Downloads.RELATIVE_PATH} = ?",
                    arrayOf("${Environment.DIRECTORY_DOWNLOADS}/Gitaru/"),
                    "${MediaStore.Downloads.DATE_ADDED} DESC"
                ) ?: throw IllegalStateException("Could not query Android Downloads.")
                cursor.use {
                    val idIndex = it.getColumnIndexOrThrow(MediaStore.Downloads._ID)
                    val nameIndex = it.getColumnIndexOrThrow(MediaStore.Downloads.DISPLAY_NAME)
                    val mimeIndex = it.getColumnIndexOrThrow(MediaStore.Downloads.MIME_TYPE)
                    val sizeIndex = it.getColumnIndexOrThrow(MediaStore.Downloads.SIZE)
                    val dateIndex = it.getColumnIndexOrThrow(MediaStore.Downloads.DATE_ADDED)
                    while (it.moveToNext()) {
                        val displayName = it.getString(nameIndex) ?: continue
                        val mimeType = it.getString(mimeIndex) ?: "application/octet-stream"
                        val ext = displayName.substringAfterLast('.', "").lowercase()
                        val audio = mimeType.startsWith("audio/")
                        val id = it.getLong(idIndex)
                        val uri = ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, id)
                        val timestamp = it.getLong(dateIndex) * 1000L
                        val dateFormat = java.text.SimpleDateFormat(
                            "yyyy-MM-dd'T'HH:mm:ss.SSSXXX",
                            java.util.Locale.US
                        ).apply { timeZone = java.util.TimeZone.getTimeZone("UTC") }
                        files.put(
                            JSObject()
                                .put("id", uri.toString())
                                .put("path", uri.toString())
                                .put("title", displayName.substringBeforeLast('.').ifEmpty { displayName })
                                .put("ext", ext)
                                .put("mimeType", mimeType)
                                .put("format", if (audio) "audio" else "video")
                                .put("size", it.getLong(sizeIndex))
                                .put("date", dateFormat.format(java.util.Date(timestamp)))
                                .put("status", "completed")
                        )
                    }
                }
                call.resolve(JSObject().put("supported", true).put("files", files))
            } catch (e: Exception) {
                call.reject(e.message ?: "Could not read Gitaru downloads.")
            }
        }
    }

    @PluginMethod
    fun deleteFile(call: PluginCall) {
        val uriStr = call.getString("uri")
        if (uriStr.isNullOrBlank()) {
            call.resolve(JSObject().put("deleted", false))
            return
        }
        try {
            val uri = Uri.parse(uriStr)
            val deleted = if (uri.scheme == "content") {
                context.contentResolver.delete(uri, null, null) > 0
            } else {
                java.io.File(uri.path ?: "").delete()
            }
            call.resolve(JSObject().put("deleted", deleted))
        } catch (e: Exception) {
            call.resolve(JSObject().put("deleted", false))
        }
    }

    private fun uriForExternalAccess(uri: Uri): Uri {
        if (uri.scheme != "file") return uri
        val path = uri.path ?: throw IllegalArgumentException("File location not found.")
        return FileProvider.getUriForFile(
            context,
            "${context.packageName}.fileprovider",
            java.io.File(path)
        )
    }

    private fun validateSafeUrl(raw: String): URL {
        val parsed = URL(raw)
        if (parsed.protocol != "http" && parsed.protocol != "https") {
            throw IllegalArgumentException("Only http:// and https:// URLs are supported.")
        }
        val host = parsed.host.lowercase()
        if (host == "localhost" || host.endsWith(".local")) {
            throw IllegalArgumentException("Local addresses are blocked for security.")
        }
        if (parsed.userInfo != null) {
            throw IllegalArgumentException("Links with embedded credentials are not allowed.")
        }
        val addr = InetAddress.getByName(host)
        if (addr.isLoopbackAddress || addr.isSiteLocalAddress || addr.isLinkLocalAddress || addr.isAnyLocalAddress) {
            throw IllegalArgumentException("Private network addresses are blocked for security.")
        }
        return parsed
    }

    private fun probeMediaSource(rawUrl: String): JSObject {
        val conn = (URL(rawUrl).openConnection() as HttpURLConnection).apply {
            requestMethod = "HEAD"
            connectTimeout = 12000
            readTimeout = 12000
            instanceFollowRedirects = true
            setRequestProperty("User-Agent", "Gitaru/1.0.1 (Android)")
        }
        try {
            conn.connect()
            val code = conn.responseCode
            val finalUrl = validateSafeUrl(conn.url.toString()).toString()
            val contentType = (conn.contentType ?: "").lowercase().substringBefore(";").trim()
            val contentLength = conn.contentLengthLong
            val acceptRanges = conn.getHeaderField("Accept-Ranges")?.equals("bytes", ignoreCase = true) == true
            val contentDisposition = conn.getHeaderField("Content-Disposition")
            val mediaExts = setOf("mp4", "m4v", "mkv", "webm", "mov", "avi", "flv", "ts", "mp3", "m4a", "aac", "ogg", "opus", "wav", "flac")
            val pathName = contentDisposition?.let {
                Regex("""filename\*?=(?:UTF-8'')?["']?([^"';\n]+)["']?""", RegexOption.IGNORE_CASE)
                    .find(it)?.groupValues?.getOrNull(1)?.let { filename -> Uri.decode(filename) }
            } ?: (Uri.parse(finalUrl).lastPathSegment ?: "Gitaru media")
            val pathExt = pathName.substringAfterLast('.', "").lowercase()
            val mimeExt = extensionFromMime(contentType).orEmpty()
            val hasMediaMime = contentType.startsWith("audio/") || contentType.startsWith("video/")
            val ext = if (hasMediaMime) mimeExt else pathExt.takeIf { it in mediaExts } ?: mimeExt
            val audioExts = setOf("mp3", "m4a", "aac", "ogg", "opus", "wav", "flac")
            val videoExts = setOf("mp4", "m4v", "mkv", "webm", "mov", "avi", "flv", "ts")
            val genericBinary = contentType == "application/octet-stream" && ext in mediaExts
            val isAudio = contentType.startsWith("audio/") || (genericBinary && ext in audioExts)
            val isVideo = contentType.startsWith("video/") || (genericBinary && ext in videoExts)

            if (code in 200..299 && (isAudio || isVideo || genericBinary)) {
                if (ext !in mediaExts) {
                    throw IllegalStateException("The source did not identify a supported media format.")
                }
                val formatObj = JSObject()
                    .put("id", "direct")
                    .put("url", finalUrl)
                    .put("ext", ext)
                    .put("audioOnly", isAudio)
                    .put("hasAudio", true)
                    .put("hasVideo", isVideo)
                if (contentLength > 0) formatObj.put("filesize", contentLength)
                return JSObject()
                    .put("title", pathName.substringBeforeLast('.').ifEmpty { "Gitaru media" })
                    .put("webpageUrl", finalUrl)
                    .put("engine", "direct")
                    .put("supportsResume", acceptRanges)
                    .put("formats", JSArray().put(formatObj))
            }
        } catch (_: java.io.IOException) {
            // Some supported pages reject HEAD requests; yt-dlp performs the full inspection below.
        } finally {
            conn.disconnect()
        }

        return inspectWithYtDlp(rawUrl)
    }

    private fun inspectWithYtDlp(rawUrl: String): JSObject {
        try {
            YoutubeDL.init(context.applicationContext)
            val request = YoutubeDLRequest(rawUrl)
                .addOption("--no-playlist")
                .addOption("--no-warnings")
                .addOption("--socket-timeout", "20")
            val info = withYtDlpRetries { YoutubeDL.getInfo(request) }
            val formats = info.formats.orEmpty()
            if (formats.isEmpty()) {
                throw IllegalStateException("The source did not provide downloadable media formats.")
            }

            val formatArray = JSArray()
            formats.forEachIndexed { index, item ->
                val hasVideo = item.height > 0 || (!item.vcodec.isNullOrBlank() && item.vcodec != "none")
                val hasAudio = !item.acodec.isNullOrBlank() && item.acodec != "none"
                if (!hasVideo && !hasAudio) return@forEachIndexed

                val format = JSObject()
                    .put("id", item.formatId ?: "format-$index")
                    .put("ext", item.ext ?: "media")
                    .put("audioOnly", !hasVideo && hasAudio)
                    .put("hasAudio", hasAudio)
                    .put("hasVideo", hasVideo)
                if (item.height > 0) format.put("height", item.height)
                if (item.tbr > 0) format.put("tbr", item.tbr)
                val size = item.fileSize.takeIf { it > 0 } ?: item.fileSizeApproximate
                if (size > 0) format.put("filesize", size)
                formatArray.put(format)
            }

            if (formatArray.length() == 0) {
                throw IllegalStateException("The source did not provide a supported audio or video format.")
            }
            val result = JSObject()
                .put("title", info.fulltitle ?: info.title ?: "Gitaru media")
                .put("webpageUrl", info.webpageUrl ?: rawUrl)
                .put("engine", "ytdlp")
                .put("supportsResume", false)
                .put("formats", formatArray)
            info.thumbnail?.let { result.put("thumbnail", it) }
            info.uploader?.let { result.put("uploader", it) }
            if (info.duration > 0) result.put("duration", info.duration)
            return result
        } catch (e: Exception) {
            throw IllegalStateException(friendlyYtDlpError(e.message), e)
        }
    }

    private fun <T> withYtDlpRetries(action: () -> T): T {
        var retries = 0
        while (true) {
            try {
                return action()
            } catch (e: Exception) {
                if (retries >= 2 || !isRetryableYtDlpError(e.message)) throw e
                Thread.sleep(500L * (retries + 1))
                retries++
            }
        }
    }

    private fun extensionFromMime(contentType: String): String? = when (contentType) {
        "audio/mpeg" -> "mp3"
        "audio/mp4" -> "m4a"
        "audio/aac" -> "aac"
        "audio/ogg" -> "ogg"
        "audio/opus" -> "opus"
        "audio/wav", "audio/x-wav" -> "wav"
        "audio/flac" -> "flac"
        "video/mp4" -> "mp4"
        "video/webm" -> "webm"
        "video/x-matroska" -> "mkv"
        "video/quicktime" -> "mov"
        "video/x-msvideo" -> "avi"
        "video/x-flv" -> "flv"
        "video/mp2t" -> "ts"
        else -> null
    }
}

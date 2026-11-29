package com.gitaru.app

import android.app.DownloadManager
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.content.ContextCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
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
        val rawUrl = call.getString("url") ?: call.getString("sourceUrl") ?: ""
        val title = call.getString("title") ?: "Gitaru download"
        val ext = call.getString("ext") ?: "mp4"
        val expectedSize = call.getLong("expectedSize") ?: 0L
        val notify = call.getBoolean("notify") ?: true

        if (rawUrl.isBlank()) {
            call.reject("Missing download URL.")
            return
        }

        pendingDownloadCalls[id] = call
        val intent = Intent(context, GitaruDownloadService::class.java).apply {
            action = GitaruDownloadService.ACTION_START
            putExtra(GitaruDownloadService.EXTRA_ID, id)
            putExtra(GitaruDownloadService.EXTRA_URL, rawUrl)
            putExtra(GitaruDownloadService.EXTRA_TITLE, title)
            putExtra(GitaruDownloadService.EXTRA_EXT, ext)
            putExtra(GitaruDownloadService.EXTRA_FORMAT, call.getString("format") ?: "video")
            putExtra(GitaruDownloadService.EXTRA_EXPECTED_SIZE, expectedSize)
            putExtra(GitaruDownloadService.EXTRA_NOTIFY, notify)
        }
        ContextCompat.startForegroundService(context, intent)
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
            val uri = Uri.parse(uriStr)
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

    private fun validateSafeUrl(raw: String): URL {
        val parsed = URL(raw)
        if (parsed.protocol != "http" && parsed.protocol != "https") {
            throw IllegalArgumentException("Only http:// and https:// URLs are supported.")
        }
        val host = parsed.host.lowercase()
        if (host == "localhost" || host.endsWith(".local")) {
            throw IllegalArgumentException("Local addresses are blocked for security.")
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
            setRequestProperty("User-Agent", "Gitaru/1.0 (Android)")
        }
        conn.connect()
        val code = conn.responseCode
        val finalUrl = conn.url.toString()
        val contentType = (conn.contentType ?: "").lowercase().substringBefore(";").trim()
        val contentLength = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) conn.contentLengthLong else conn.contentLength.toLong()
        val acceptRanges = conn.getHeaderField("Accept-Ranges")?.equals("bytes", ignoreCase = true) == true
        val contentDisposition = conn.getHeaderField("Content-Disposition")
        conn.disconnect()

        if (code == 401 || code == 403) {
            throw IllegalStateException("Access denied (HTTP $code). Gitaru does not bypass login or paywalls.")
        }
        if (code == 404 || code == 410) {
            throw IllegalStateException("Media unavailable or link expired (HTTP $code).")
        }
        if (code == 429) {
            throw IllegalStateException("Server rate-limited this request. Wait and retry.")
        }

        val mediaExts = setOf("mp4", "m4v", "mkv", "webm", "mov", "avi", "flv", "ts", "mp3", "m4a", "aac", "ogg", "opus", "wav", "flac")
        val pathName = contentDisposition?.let {
            Regex("""filename\*?=(?:UTF-8'')?["']?([^"';\n]+)["']?""", RegexOption.IGNORE_CASE)
            .find(it)?.groupValues?.getOrNull(1)?.let { filename -> Uri.decode(filename) }
        } ?: (Uri.parse(finalUrl).lastPathSegment ?: "Gitaru media")
        val pathExt = pathName.substringAfterLast('.', "").lowercase()
        val mimeExt = extensionFromMime(contentType).orEmpty()
        val ext = if (pathExt in mediaExts) pathExt else mimeExt
        val isAudio = contentType.startsWith("audio/") || ext in setOf("mp3", "m4a", "aac", "ogg", "opus", "wav", "flac")
        val isVideo = contentType.startsWith("video/") || ext in setOf("mp4", "m4v", "mkv", "webm", "mov", "avi", "flv", "ts")

        if (isAudio || isVideo || (contentType == "application/octet-stream" && ext in mediaExts)) {
            val detectedExt = ext.ifEmpty {
                throw IllegalStateException("The source did not identify a supported media format.")
            }
            val formatObj = JSObject()
                .put("id", "direct")
                .put("url", finalUrl)
                .put("ext", detectedExt)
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

        // Inspect public HTML page safely for OpenGraph / HTML5 media tags
        val htmlConn = (URL(finalUrl).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 12000
            readTimeout = 12000
            setRequestProperty("User-Agent", "Gitaru/1.0 (Android)")
        }
        htmlConn.connect()
        val htmlCode = htmlConn.responseCode
        if (htmlCode == 401 || htmlCode == 403) {
            htmlConn.disconnect()
            throw IllegalStateException("This page requires login or authorization (HTTP $htmlCode).")
        }
        val html = htmlConn.inputStream.bufferedReader().use { reader ->
            val buf = CharArray(256 * 1024)
            val n = reader.read(buf)
            if (n > 0) String(buf, 0, n) else ""
        }
        htmlConn.disconnect()

        val lower = html.lowercase()
        if ("widevine" in lower || "fairplay" in lower || "playready" in lower || "encrypted-media" in lower) {
            throw IllegalStateException("This media uses DRM copy protection. Gitaru does not bypass DRM.")
        }

        val mediaUrl = extractMetaContent(html, "og:video:secure_url")
            ?: extractMetaContent(html, "og:video:url")
            ?: extractMetaContent(html, "og:video")
            ?: extractMetaContent(html, "og:audio")
            ?: Regex("""<(?:video|audio|source)[^>]+src=["']([^"']+)["']""", RegexOption.IGNORE_CASE)
                .find(html)?.groupValues?.getOrNull(1)

        if (mediaUrl.isNullOrBlank()) {
            throw IllegalStateException("No direct downloadable media stream found at this URL.")
        }

        val resolvedMedia = URL(URL(finalUrl), mediaUrl).toString()
        val resolvedExt = Uri.parse(resolvedMedia).lastPathSegment?.substringAfterLast('.', "")?.lowercase().orEmpty()
        if (resolvedExt in setOf("m3u8", "mpd")) {
            throw IllegalStateException("This source provides an adaptive streaming manifest. Android currently supports direct media files only.")
        }
        val mediaExt = resolvedExt.takeIf { it in mediaExts } ?: run {
            val mediaConn = (URL(resolvedMedia).openConnection() as HttpURLConnection).apply {
                requestMethod = "HEAD"
                connectTimeout = 12000
                readTimeout = 12000
                instanceFollowRedirects = true
                setRequestProperty("User-Agent", "Gitaru/1.0 (Android)")
            }
            mediaConn.connect()
            val mediaCode = mediaConn.responseCode
            val mediaType = (mediaConn.contentType ?: "").lowercase().substringBefore(";").trim()
            mediaConn.disconnect()
            if (mediaCode !in 200..299) {
                throw IllegalStateException("Could not identify the media format (HTTP $mediaCode).")
            }
            extensionFromMime(mediaType)?.takeIf { it in mediaExts }
                ?: throw IllegalStateException("The source did not identify a supported media format.")
        }
        val title = extractMetaContent(html, "og:title")
            ?: Regex("""<title[^>]*>([^<]+)</title>""", RegexOption.IGNORE_CASE).find(html)?.groupValues?.getOrNull(1)?.trim()
            ?: "Gitaru media"
        val thumbRaw = extractMetaContent(html, "og:image")
        val thumb = thumbRaw?.let {
            runCatching { URL(URL(finalUrl), it.replace("&amp;", "&")).toString() }.getOrNull()
        }

        val audioExts = setOf("mp3", "m4a", "aac", "ogg", "opus", "wav", "flac")
        val sourceFormats = Regex("""<(?:source|video|audio)\b[^>]*>""", RegexOption.IGNORE_CASE)
            .findAll(html)
            .mapNotNull { match ->
                val tag = match.value
                val source = Regex("""\bsrc=["']([^"']+)["']""", RegexOption.IGNORE_CASE)
                    .find(tag)?.groupValues?.getOrNull(1) ?: return@mapNotNull null
                val sourceUrl = URL(URL(finalUrl), source.replace("&amp;", "&")).toString()
                val safeSource = try {
                    validateSafeUrl(sourceUrl).toString()
                } catch (_: Exception) {
                    return@mapNotNull null
                }
                val sourceExt = Uri.parse(safeSource).lastPathSegment?.substringAfterLast('.', "")?.lowercase()
                    ?: return@mapNotNull null
                if (sourceExt !in mediaExts || sourceExt in setOf("m3u8", "mpd")) return@mapNotNull null
                val sourceIsAudio = sourceExt in audioExts || Regex("""\btype=["']audio/""", RegexOption.IGNORE_CASE).containsMatchIn(tag)
                val height = Regex("""\b(?:height|data-height)=["']?(\d{3,4})""", RegexOption.IGNORE_CASE)
                    .find(tag)?.groupValues?.getOrNull(1)?.toIntOrNull()
                    ?: Regex("""\blabel=["'](\d{3,4})p["']""", RegexOption.IGNORE_CASE)
                        .find(tag)?.groupValues?.getOrNull(1)?.toIntOrNull()
                JSObject()
                    .put("id", "source-${safeSource.hashCode()}")
                    .put("url", safeSource)
                    .put("ext", sourceExt)
                    .put("audioOnly", sourceIsAudio)
                    .put("hasAudio", sourceIsAudio)
                    .put("hasVideo", !sourceIsAudio)
                    .apply { if (height != null) put("height", height) }
            }
            .distinctBy { it.getString("url") }
            .toList()

        val formats = if (sourceFormats.isNotEmpty()) sourceFormats else {
            val safeResolvedMedia = validateSafeUrl(resolvedMedia).toString()
            val audio = mediaExt in audioExts
            listOf(
                JSObject()
                    .put("id", "extracted")
                    .put("url", safeResolvedMedia)
                    .put("ext", mediaExt)
                    .put("audioOnly", audio)
                    .put("hasAudio", true)
                    .put("hasVideo", !audio)
            )
        }

        return JSObject()
            .put("title", title)
            .put("thumbnail", thumb)
            .put("webpageUrl", finalUrl)
            .put("engine", "direct")
            .put("supportsResume", true)
            .put("formats", JSArray().apply { formats.forEach { put(it) } })
    }

    private fun extractMetaContent(html: String, propertyName: String): String? {
        val pattern = Regex(
            """<meta[^>]+(?:property|name)=["']${Regex.escape(propertyName)}["'][^>]+content=["']([^"']+)["']""",
            RegexOption.IGNORE_CASE
        )
        return pattern.find(html)?.groupValues?.getOrNull(1)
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

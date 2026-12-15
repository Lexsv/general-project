package io.github.lexsv.generalproject

import org.junit.Assert.*
import org.junit.Test

class OriginTest {
    @Test fun strictAuthority() {
        val server = Origin.parse("https://fixture.invalid:443/", false)!!
        assertTrue(server.permits("https://fixture.invalid/api?q=ok"))
        listOf("http://fixture.invalid", "https://fixture.invalid.evil", "https://fixture.invalid:444",
            "https://fixture.invalid@other.invalid", "file:///local", "content://local", "javascript:alert(1)",
            "https://fixture.invalid\\@other.invalid").forEach { assertFalse(server.permits(it)) }
    }

    @Test fun restrictedResources() {
        val server = Origin.parse("https://fixture.invalid", false)!!
        assertTrue(server.allowsResource(server.url + "/mobile#playground", true, false))
        assertTrue(server.allowsResource(server.url + "/assets/index-123.js", false, false))
        assertTrue(server.allowsResource(server.url + "/api/mobile", false, false))
        for (path in listOf("/", "/admin", "/api/access/desktop", "/api/credentials/openai/reveal",
            "/assets/../admin.js", "/api/mobile/%2e%2e/admin")) {
            assertFalse(server.allowsResource(server.url + path, true, false))
            assertFalse(server.allowsResource(server.url + path, false, false))
        }
    }

    @Test fun strictSettings() {
        listOf("https://fixture.invalid/path", "https://a.b:0", "https://a.b:65536", "https://a.b:",
            "https://a.b?q", "https://user@a.b", "http://127.0.0.1:18585").forEach {
            assertNull(Origin.parse(it, false))
        }
        assertNotNull(Origin.parse("http://127.0.0.1:18585", true))
        assertNull(Origin.parse("http://fixture.invalid", true))
    }
}

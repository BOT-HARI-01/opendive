package inc.`fun`.opendive.targeting

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class NavigationPolicyTest {
    @Test
    fun `application windows are addressable`() {
        assertTrue(NavigationPolicy.allows(WindowType.APPLICATION, "com.android.chrome", false))
        assertTrue(NavigationPolicy.allows(WindowType.APPLICATION, "com.google.android.gm", false))
    }

    @Test
    fun `system ui is only addressable when it is a navigation panel`() {
        assertTrue(NavigationPolicy.allows(WindowType.SYSTEM, "com.android.systemui", true))
        assertFalse(NavigationPolicy.allows(WindowType.SYSTEM, "com.android.systemui", false))
    }

    @Test
    fun `permission controllers and installers are never addressable`() {
        for (pkg in listOf(
            "com.android.permissioncontroller",
            "com.google.android.permissioncontroller",
            "com.android.packageinstaller",
            "com.google.android.packageinstaller",
        )) {
            assertFalse(NavigationPolicy.allows(WindowType.APPLICATION, pkg, false))
            assertFalse(NavigationPolicy.allows(WindowType.SYSTEM, pkg, true))
        }
    }

    @Test
    fun `other system windows are not addressable`() {
        assertFalse(NavigationPolicy.allows(WindowType.SYSTEM, "com.android.phone", false))
        assertFalse(NavigationPolicy.allows(4, "com.example.app", false))
    }
}

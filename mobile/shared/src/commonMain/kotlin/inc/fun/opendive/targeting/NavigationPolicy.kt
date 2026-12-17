package inc.`fun`.opendive.targeting

/** Android AccessibilityWindowInfo type constants used by the shared policy. */
object WindowType {
    const val APPLICATION = 1
    const val SYSTEM = 3
}

/**
 * Pure navigation policy: which windows Opendive may target.
 *
 * Mirrors joyride's navigationAllowed: only application windows and specific
 * System UI panels (notifications, quick settings, volume) are addressable;
 * permission controllers and package installers are never addressable.
 */
object NavigationPolicy {
    private val blockedPackages = setOf(
        "com.android.permissioncontroller",
        "com.google.android.permissioncontroller",
        "com.android.packageinstaller",
        "com.google.android.packageinstaller",
    )

    fun allows(type: Int, pkg: String, isNavigationPanel: Boolean): Boolean {
        if (type != WindowType.APPLICATION && type != WindowType.SYSTEM) return false
        if (pkg in blockedPackages) return false
        return when (pkg) {
            "com.android.systemui" -> isNavigationPanel
            else -> type == WindowType.APPLICATION
        }
    }
}

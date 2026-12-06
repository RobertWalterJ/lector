// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import androidx.core.content.FileProvider;

/**
 * Hands the downloaded update to Android's installer. A subclass, because the manifest already
 * declares Capacitor's own FileProvider and two components cannot share one class name.
 */
public class UpdaterFileProvider extends FileProvider {}

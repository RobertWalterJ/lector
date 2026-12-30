// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

import androidx.core.content.FileProvider;

/** Shares finished exports (cache/exports only) with other apps. Own subclass and authority, like the updater's. */
public class ExportFileProvider extends FileProvider {}

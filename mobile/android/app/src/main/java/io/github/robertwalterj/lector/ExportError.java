// SPDX-License-Identifier: GPL-3.0-or-later
package io.github.robertwalterj.lector;

/** A failure the export code can name. The code reaches the web layer as the rejection code. */
final class ExportError extends Exception {
    final String code;

    ExportError(String code, String message) {
        super(message);
        this.code = code;
    }

    static ExportError cancelled() {
        return new ExportError("cancelled", "Cancelled.");
    }
}

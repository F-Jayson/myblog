import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Executors;
import net.sourceforge.plantuml.BlockUml;
import net.sourceforge.plantuml.FileFormat;
import net.sourceforge.plantuml.FileFormatOption;
import net.sourceforge.plantuml.SourceStringReader;
import net.sourceforge.plantuml.core.Diagram;
import net.sourceforge.plantuml.error.PSystemError;

/**
 * PlantUML HTTP renderer bound to the IPv4 loopback address only.
 * The process accepts POST /svg and nothing else.
 */
public final class LocalPuml {
	static final int MAX_BODY_BYTES = 64 * 1024;

	private LocalPuml() {}

	public static void main(String[] args) throws Exception {
		if (args.length != 2 || !"127.0.0.1".equals(args[0])) {
			System.err.println("usage: LocalPuml 127.0.0.1 <port>");
			System.exit(1);
			return;
		}
		final int port = Integer.parseInt(args[1]);
		if (port < 1 || port > 65535) {
			System.err.println("invalid port");
			System.exit(1);
			return;
		}
		final HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", port), 0);
		final InetSocketAddress bound = server.getAddress();
		if (bound == null || bound.getAddress() == null || !bound.getAddress().isLoopbackAddress()) {
			System.err.println("LocalPuml failed to bind 127.0.0.1");
			System.exit(2);
			return;
		}
		server.createContext("/svg", LocalPuml::handle);
		server.setExecutor(Executors.newFixedThreadPool(2));
		server.start();
	}

	private static void handle(HttpExchange exchange) throws IOException {
		try {
			if (!"/svg".equals(exchange.getRequestURI().getPath())) {
				write(exchange, 404, "text/plain; charset=utf-8", null, "not found".getBytes(StandardCharsets.UTF_8));
				return;
			}
			if (!"POST".equals(exchange.getRequestMethod())) {
				exchange.getResponseHeaders().set("Allow", "POST");
				write(exchange, 405, "text/plain; charset=utf-8", null, "method not allowed".getBytes(StandardCharsets.UTF_8));
				return;
			}
			if (declaredLengthExceeds(exchange)) {
				write(exchange, 413, "text/plain; charset=utf-8", null, "payload too large".getBytes(StandardCharsets.UTF_8));
				return;
			}
			final byte[] body = readLimited(exchange.getRequestBody(), MAX_BODY_BYTES);
			if (body == null) {
				write(exchange, 413, "text/plain; charset=utf-8", null, "payload too large".getBytes(StandardCharsets.UTF_8));
				return;
			}
			final Rendered rendered = renderSvg(body);
			write(exchange, 200, "image/svg+xml", rendered.error, rendered.svg);
		} catch (Exception error) {
			write(exchange, 500, "text/plain; charset=utf-8", null, String.valueOf(error).getBytes(StandardCharsets.UTF_8));
		} finally {
			exchange.close();
		}
	}

	private static boolean declaredLengthExceeds(HttpExchange exchange) {
		final String declared = exchange.getRequestHeaders().getFirst("Content-Length");
		if (declared == null || declared.isBlank()) return false;
		try {
			return Long.parseLong(declared.trim()) > MAX_BODY_BYTES;
		} catch (NumberFormatException error) {
			return false;
		}
	}

	/** @return null when the body is larger than {@code max} bytes */
	private static byte[] readLimited(InputStream input, int max) throws IOException {
		final ByteArrayOutputStream buffer = new ByteArrayOutputStream();
		final byte[] chunk = new byte[8192];
		int total = 0;
		int read;
		while ((read = input.read(chunk)) != -1) {
			if (total > max - read) return null;
			buffer.write(chunk, 0, read);
			total += read;
		}
		return buffer.toByteArray();
	}

	private static Rendered renderSvg(byte[] body) throws IOException {
		final String source = new String(body, StandardCharsets.UTF_8);
		final ByteArrayOutputStream svg = new ByteArrayOutputStream();
		final SourceStringReader reader = new SourceStringReader(source);
		reader.outputImage(svg, new FileFormatOption(FileFormat.SVG));
		String error = null;
		for (BlockUml block : reader.getBlocks()) {
			final Diagram diagram = block.getDiagram();
			if (!(diagram instanceof PSystemError systemError) || systemError.getFirstError() == null) continue;
			final String message = systemError.getFirstError().getError();
			error = headerSafe(message == null ? "" : message);
			break;
		}
		return new Rendered(svg.toByteArray(), error);
	}

	private static String headerSafe(String value) {
		final StringBuilder builder = new StringBuilder();
		for (int index = 0; index < value.length() && builder.length() < 400; index += 1) {
			final char current = value.charAt(index);
			if (current == '\r' || current == '\n' || current == '\t') builder.append(' ');
			else if (current >= 32 && current <= 126) builder.append(current);
		}
		final String text = builder.toString().trim();
		return text.isEmpty() ? "diagram error" : text;
	}

	private static void write(HttpExchange exchange, int status, String contentType, String diagramError, byte[] body) throws IOException {
		exchange.getResponseHeaders().set("Content-Type", contentType);
		if (diagramError != null) exchange.getResponseHeaders().set("X-PlantUML-Diagram-Error", diagramError);
		exchange.sendResponseHeaders(status, body.length);
		try (OutputStream output = exchange.getResponseBody()) {
			output.write(body);
		}
	}

	private record Rendered(byte[] svg, String error) {}
}

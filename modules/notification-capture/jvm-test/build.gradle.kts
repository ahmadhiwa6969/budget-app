// Runs the capture core (android/src/main/java/app/budget/capture/core, pure Kotlin) on the JVM.
// Run: gradle -p modules/notification-capture/jvm-test test
// No jvmToolchain: it runs on whichever JDK is installed (17 in CI).
plugins {
  kotlin("jvm") version "2.1.21"
}

repositories { mavenCentral() }

sourceSets {
  main { kotlin.srcDir("../android/src/main/java/app/budget/capture/core") }
  test { kotlin.srcDir("src/test/kotlin") }
}

dependencies {
  testImplementation(kotlin("test"))
  testImplementation("org.json:json:20240303") // reads tests/fixtures/capture-gate-vectors.json; tests only
}

val vectors = rootDir.resolve("../../../tests/fixtures/capture-gate-vectors.json").canonicalFile

tasks.test {
  useJUnitPlatform()
  inputs.file(vectors)
  systemProperty("vectors", vectors.path)
  testLogging { events("failed"); exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
}
